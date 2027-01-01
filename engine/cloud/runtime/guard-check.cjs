#!/usr/bin/env node
'use strict';
/**
 * guard-check.cjs — the two deterministic halves of a guarded write.
 *
 *   --command -    the command on stdin, through the harness's own guard, offline.
 *                  Exit 2 DENIED, 0 NO_OBJECTION (not an approval).
 *   --verdict -    DashClaw's raw guard reply on stdin. 0 PROCEED, 3 WAIT, 2 BLOCKED.
 *   --approval -   DashClaw's raw wait_for_approval reply on stdin. 0 PROCEED, 3 WAIT, 2 BLOCKED.
 *
 * It opens no connection and reads no credential. Anything it does not recognise is BLOCKED.
 */
const fs = require('fs');
const path = require('path');

const GUARD_ROOT = path.join(__dirname, '..', 'guard');

/** The shared guard approves when its policy file is gone, so the policy is checked first. */
function policyProblem(root = GUARD_ROOT) {
  try {
    const g = JSON.parse(fs.readFileSync(path.join(root, 'core', 'safety', 'guards.json'), 'utf8')).guards || {};
    if (!(g.hardStops?.requireApprovalPatterns || []).length) return 'policy has no hard stops';
    if (!(g.secretScan?.secretPathRegexes || []).length || g.secretScan.enabled === false) return 'policy has no secret rules';
    return null;
  } catch (_) { return 'policy missing or unreadable'; }
}

/** The same command as a shell would read it: continuations and newlines joined, git's own options dropped,
 *  and split `rm` flags joined. */
function plainForm(command) {
  return command.replace(/\\\r?\n/g, ' ').replace(/\s+/g, ' ')
    .replace(/\bgit((?: (?:-[Cc] \S+|--(?:git-dir|work-tree|namespace)[= ]\S+|--no-pager|-p))+) /g, 'git ')
    .replace(/\brm((?: -[A-Za-z]+)+) /g, (m, f) => (/r/i.test(f) && /f/.test(f) ? 'rm -rf ' : m));
}

async function checkCommand(command, root = GUARD_ROOT) {
  const bad = policyProblem(root);
  if (bad) return { result: 'DENIED', reason: bad };
  if (!String(command || '').trim()) return { result: 'DENIED', reason: 'no command given' };
  try {
    const { handleGuard } = require(path.join(root, 'engine', 'hooks', 'dashclaw-guard.cjs'));
    for (const form of new Set([command, plainForm(command)])) {
      const r = await handleGuard({ tool_name: 'Bash', tool_input: { command: form } }, { getDashClawConfig: () => ({ enabled: false }) });
      // The guard quotes the command in its reason; a command can hold a secret, so that is not repeated.
      if (!r || r.permissionDecision !== 'allow') return { result: 'DENIED', reason: 'matches a hard stop or a secret rule' };
    }
    return { result: 'NO_OBJECTION', reason: 'not an approval; ask DashClaw before a consequential write' };
  } catch (_) { return { result: 'DENIED', reason: 'guard could not run' }; }
}

const blocked = (reason) => ({ result: 'BLOCKED', reason });

function parseReply(text) {
  let v;
  try { v = JSON.parse(text); } catch (_) { return { bad: 'reply is empty or not JSON' }; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { bad: 'reply is not an object' };
  if (v.error || v.isError || v.ok === false) return { bad: 'reply reports an error' };
  if (v.simulated || v.dry_run || v.mock || v.test) return { bad: 'reply is marked as simulated' };
  if (v.expired || /^(denied|rejected|expired|cancell?ed|error|failed|blocked|timed?_?out)/i.test(String(v.status || ''))) return { bad: 'reply contradicts itself or is no longer valid' };
  return { v };
}
/** The id the reply belongs to, so an answer about another act is noticed. */
const about = (v) => (/^[\w-]{1,80}$/.test(v.action_id || '') ? `action_id ${v.action_id}` : 'the reply names no action_id');

function classifyVerdict(text) {
  const { v, bad } = parseReply(text);
  if (bad) return blocked(bad);
  if (v.decision === 'allow' || v.decision === 'warn') return { result: 'PROCEED', reason: `guard said ${v.decision}; ${about(v)}` };
  if (v.decision === 'require_approval') return { result: 'WAIT', reason: v.recorded === true && v.action_id ? `wait on ${about(v)}` : 'record it as pending_approval first' };
  return blocked(v.decision === 'block' ? 'guard said block' : 'no recognised decision');
}

function classifyApproval(text) {
  const { v, bad } = parseReply(text);
  if (bad) return blocked(bad);
  if (v.already_used) return blocked('this approval was already used');
  if (v.approved === true && /^(pending|waiting)/i.test(String(v.status || ''))) return blocked('reply contradicts itself');
  if (v.approved === true && !v.timed_out) return { result: 'PROCEED', reason: `approved for one run; ${about(v)}` };
  if (v.timed_out === true && v.approved !== true) return { result: 'WAIT', reason: 'nobody has answered yet' };
  return blocked(v.approved === false ? 'denied' : 'no recognised answer');
}

const EXIT = { NO_OBJECTION: 0, PROCEED: 0, DENIED: 2, BLOCKED: 2, WAIT: 3 };

if (require.main === module) {
  (async () => {
    const mode = process.argv[2];
    let input = '';
    try { input = fs.readFileSync(0, 'utf8'); } catch (_) { /* no stdin: falls through as empty */ }
    const r = mode === '--command' ? await checkCommand(input)
      : mode === '--verdict' ? classifyVerdict(input)
        : mode === '--approval' ? classifyApproval(input)
          : blocked('usage: --command - | --verdict - | --approval -');
    console.log(`${r.result}: ${r.reason}`);
    process.exit(EXIT[r.result]);
  })();
}

module.exports = { policyProblem, checkCommand, classifyVerdict, classifyApproval };
