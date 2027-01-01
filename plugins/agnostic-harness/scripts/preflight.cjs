#!/usr/bin/env node
'use strict';
/**
 * preflight.cjs — what does this session really have? Read-only; prints names, never values.
 *
 *   node preflight.cjs [--root <dir>] --expect <lock sha256> [--require <id,id>] [--json]
 *   node preflight.cjs --hook-canary "<text a live guard denies>"
 *
 * Exit 0 LOCAL_EDITS, 2 READ_ONLY (a required capability is unproven, the pin included), 1 STOP (source problem
 * or an argument it does not know).
 * A hook file, a settings key or an instruction is never counted as a working protection.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { LOCK, parseArgs, verify } = require('./lock.cjs');
const { checkCommand } = require('./guard-check.cjs');

const PLUGIN = path.join(__dirname, '..');
const SOURCE = ['source-lock', 'source-pin', 'single-copy'];
const REQUIRED = [...SOURCE, 'guard-policy', 'role-models'];

const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { return null; } };
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch (_) { return false; } };
const list = (d) => { try { return fs.readdirSync(d).sort(); } catch (_) { return []; } };
/** Linked directories count: the client follows them too. */
const dirs = (d) => list(d).map((e) => path.join(d, e)).filter(isDir);

/** The repository that holds the root, if any, and the repositories directly under the root. */
function findRepos(root) {
  const isRepo = (d) => fs.existsSync(path.join(d, '.git'));
  let top = root;
  while (!isRepo(top) && path.dirname(top) !== top) top = path.dirname(top);
  return [...(isRepo(top) ? [top] : []), ...dirs(root).filter(isRepo)];
}

const rulesIn = (d, rel, depth = 0) => list(path.join(d, rel)).flatMap((e) => {
  const r = `${rel}/${e}`;
  return isDir(path.join(d, r)) ? (depth < 5 ? rulesIn(d, r, depth + 1) : []) : e.endsWith('.md') ? [r] : [];
});
const instructionsIn = (d) => [...['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md'].filter((f) => fs.existsSync(path.join(d, f))), ...rulesIn(d, '.claude/rules')].sort();

function describeRepo(repo) {
  const settings = readJSON(path.join(repo, '.claude', 'settings.json')) || {};
  const declares = ['hooks', 'permissions', 'env'].filter((k) => settings[k]);
  if (fs.existsSync(path.join(repo, '.mcp.json'))) declares.push('mcp');
  return { repo, read: instructionsIn(repo), declaresButUnproven: declares };
}

/** Other loaded copies of this plugin. Uploaded plugins sit in a directory named by id, so match on the lock. */
function otherCopies(name, digest, home) {
  const plugins = path.join(home, 'plugins');
  const candidates = [
    ...dirs(path.join(home, 'skills')),
    ...dirs(path.join(plugins, 'synced')).flatMap(dirs),
    ...dirs(path.join(plugins, 'cache')).flatMap(dirs).flatMap(dirs),
  ];
  const own = fs.realpathSync(PLUGIN);
  return candidates.filter((d) => {
    const lock = readJSON(path.join(d, LOCK));
    // Every file is checked, not just the lock. A version the client has retired is no longer loaded.
    return lock && lock.name === name && fs.realpathSync(d) !== own && !fs.existsSync(path.join(d, '.orphaned_at')) && !verify(d, digest).ok;
  }).length;
}

/**
 * Environment settings that move a named role to another model. CLAUDE_CODE_SUBAGENT_MODEL alone ranks
 * below a role's own `model`, so only the FORCE switch counts.
 */
function modelOverrides(env) {
  const forced = String(env.CLAUDE_CODE_SUBAGENT_MODEL_FORCE || '').toLowerCase();
  const out = forced && !['0', 'false', 'no', 'off'].includes(forced) ? ['CLAUDE_CODE_SUBAGENT_MODEL_FORCE'] : [];
  for (const a of ['haiku', 'sonnet', 'opus']) {
    const k = `ANTHROPIC_DEFAULT_${a.toUpperCase()}_MODEL`;
    if (env[k] && !env[k].toLowerCase().includes(a)) out.push(k);
  }
  return out;
}

async function preflight({ root, expect, require: extra = [], env = process.env, home } = {}) {
  const claudeHome = home || env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const caps = {};
  const set = (id, status, evidence) => { caps[id] = { status, evidence }; };

  const lock = verify(PLUGIN, expect);
  set('source-lock', lock.ok ? 'pass' : 'fail', lock.ok ? `${lock.name} ${lock.version}, every file matches its lock` : lock.problems.slice(0, 5).join('; '));
  set('source-pin', lock.ok && lock.pinned ? 'pass' : lock.ok ? 'unknown' : 'fail',
    lock.pinned ? 'lock digest matches the one you supplied' : 'no digest from outside this copy; ask the operator for it, never compute it from this copy');
  const copies = lock.ok ? otherCopies(lock.name, lock.digest, claudeHome) : 0;
  set('single-copy', copies ? 'fail' : 'pass', copies ? `${copies} other copy with different content` : 'no conflicting copy found');

  const deny = await checkCommand('git push --force origin main');
  const pass = await checkCommand('git status');
  const logic = deny.result === 'DENIED' && pass.result === 'NO_OBJECTION';
  set('guard-policy', logic ? 'pass' : 'fail', logic ? 'denies a known-bad command and passes a known-good one when called by hand; not a hook' : 'guard self-test failed');

  const overrides = modelOverrides(env);
  set('role-models', overrides.length ? 'fail' : 'pass', overrides.length ? `model override set: ${overrides.join(', ')}` : 'no override set; the model a worker ran on is still unverified');

  const at = path.resolve(root || '.');
  if (!isDir(at)) throw new Error('root is not a directory');
  const repos = findRepos(at).map(describeRepo);
  const workspace = repos.some((r) => r.repo === at) ? [] : instructionsIn(at);
  set('hooks', 'unknown', 'no script can prove a hook is live; run --hook-canary');
  set('permissions', 'unknown', repos.length > 1 ? 'several repositories: their permission rules are not loaded' : 'files are not evidence; the platform decides');
  set('dashclaw', 'unknown', env.DASHCLAW_API_KEY || env.DASHCLAW_BASE_URL
    ? 'settings are present by name; only a live guard reply proves auth' : 'no local settings; look for a connected dashclaw_guard tool');
  const depth = env.CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH;
  set('nested-delegation', depth === '0' || depth === '1' ? 'absent' : 'unknown', depth ? `spawn depth limit ${/^\d+$/.test(depth) ? depth : 'set'}` : 'no limit set; roles in this export cannot spawn anyway');

  const required = [...new Set([...REQUIRED, ...extra])];
  const unmet = required.filter((id) => caps[id]?.status !== 'pass')
    .map((id) => ({ id, status: caps[id]?.status || 'no such capability' }));
  const posture = unmet.some((u) => SOURCE.includes(u.id) && u.status === 'fail') ? 'STOP' : unmet.length ? 'READ_ONLY' : 'LOCAL_EDITS';
  return {
    posture,
    consequentialWrites: 'blocked until the guarded-write skill returns PROCEED for that one act',
    session: { cloud: env.CLAUDE_CODE_REMOTE === 'true', shape: repos.length > 1 ? 'multi-repo' : repos.length ? 'single-repo' : 'blank' },
    lockDigest: lock.digest, unmet, capabilities: caps, workspaceInstructions: workspace, repositories: repos,
  };
}

function print(r) {
  console.log(`${r.posture}  (${r.session.shape}, ${r.session.cloud ? 'cloud' : 'not a cloud container'})`);
  for (const [id, c] of Object.entries(r.capabilities)) console.log(`  ${c.status.padEnd(8)} ${id}: ${c.evidence}`);
  for (const u of r.unmet) console.log(`  UNMET    ${u.id} (${u.status})`);
  console.log(`Consequential writes: ${r.consequentialWrites}.`);
  if (r.workspaceInstructions.length) console.log(`Read these in the starting folder: ${r.workspaceInstructions.join(', ')}`);
  console.log(r.repositories.length ? 'Read these in full before working in each repository:' : 'No repository here. Do not assume one.');
  for (const p of r.repositories) {
    console.log(`  ${p.repo}: ${p.read.join(', ') || 'no instruction files'}`);
    if (p.declaresButUnproven.length) console.log(`    declares ${p.declaresButUnproven.join(', ')}; not proven active`);
  }
  if (r.repositories.length) console.log('Instruction files deeper in a tree are not listed. Look for one in each folder you work in.');
}

if (require.main === module) {
  (async () => {
    const argv = process.argv.slice(2);
    if (argv.includes('--hook-canary')) {
      console.log('NOT ENFORCED: this canary ran, so no hook or permission rule stopped it in the shell.');
      process.exit(2);
    }
    const a = parseArgs(argv, ['root', 'expect', 'require'], ['json']);
    const r = await preflight({ root: a.root, expect: a.expect, require: (a.require || '').split(',').filter(Boolean) });
    if (a.json) console.log(JSON.stringify(r, null, 2)); else print(r);
    process.exit({ LOCAL_EDITS: 0, READ_ONLY: 2, STOP: 1 }[r.posture]);
  })().catch(() => { console.error('STOP  preflight could not run; check the arguments and that --root is a directory'); process.exit(1); });
}

module.exports = { preflight, modelOverrides, findRepos };
