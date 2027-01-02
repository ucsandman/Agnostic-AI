import { createHash } from 'node:crypto';
import { severity } from '../gitradar/gitradar.cjs';

const minute = 60000;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const token = x => typeof x === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(x);
const sha = x => typeof x === 'string' && /^[0-9a-f]{40}$/.test(x);
const count = x => Number.isSafeInteger(x) && x >= 0;
const positive = x => count(x) && x > 0;
const bool = x => typeof x === 'boolean';
const oneOf = (...values) => x => values.includes(x);
const list = check => xs => Array.isArray(xs) && Array.from(xs).every(check);
const record = shape => x => !!x && typeof x === 'object' && !Array.isArray(x)
  && Object.keys(x).length === Object.keys(shape).length
  && Object.entries(shape).every(([k, check]) => Object.hasOwn(x, k) && check(x[k]));

const relative = x => typeof x === 'string' && x.split('/').every(token);
const artifact = record({ path: relative, blob: sha, currentBlob: x => x === null || sha(x) });
const identity = { provider: oneOf('codex','claude-desktop','claude-cloud'), session: token, turn: token };
const receipt = record({
  version: oneOf(1), ...identity, observed: positive, updated: positive, revision: token,
  runtime: oneOf('starting','running','warning','limit','handing_off','waiting','handed_off','ended','lost'),
  archived: bool, personal: bool, pinned: bool, unread: bool, activeTask: bool,
  workers: bool, decision: bool, uniqueArtifacts: bool, holds: list(token),
  disposition: oneOf('unknown','shipped','failed-experiment'),
  repo: record({ owner: token, name: token, path: relative, base: sha, head: sha, tip: sha,
    baseAncestor: bool, headAncestor: bool }),
  tree: record({ error: bool, noUpstream: bool, unpushedCount: count, goneCount: count,
    dirtyCount: count, untrackedCount: count }),
  pr: x => x === null || record({ number: positive, head: sha, merged: bool,
    merge: sha, mergeAncestor: bool })(x),
  ci: record({ head: sha, status: oneOf('success','pending','failure','unknown') }),
  task: record({ id: token, tip: sha, verdict: oneOf('pass','fail','insufficient_spec','malformed'),
    ran: count, test_tier: count, accepted: bool, required: list(relative) }),
  artifacts: list(artifact),
});

function canonical(x) {
  if (Array.isArray(x)) return x.map(canonical);
  if (x && typeof x === 'object') return Object.keys(x).sort().map(k => [k, canonical(x[k])]);
  return x;
}
function fingerprint({ observed, ...state }) { return hash(canonical(state)); }
function key(r) { return hash([r.provider, r.session]); }
function identifiable(r) { return token(r?.provider) && token(r?.session); }

// All repository fields describe the same observation. A squash requires
// evidence for both the exact submitted head and the integrated merge.
function stop(r) {
  if (r.updated > r.observed) return 'clock';
  if (r.archived) return 'archived';
  if (r.personal || r.pinned || r.unread) return 'protected';
  if (r.runtime === 'lost') return 'lost';
  if (r.workers || r.activeTask || !['ended','handed_off','waiting'].includes(r.runtime)) return 'active';
  if (r.decision || r.runtime === 'waiting') return 'waiting';
  if (r.holds.length || r.uniqueArtifacts) return 'hold';
  if (r.disposition === 'unknown') return 'disposition';
  if (severity(r.tree) !== 1 || r.tree.untrackedCount) return 'worktree';
  const { repo, pr, ci, task, artifacts } = r;
  if (!repo.baseAncestor) return 'base';
  if (r.disposition === 'failed-experiment') {
    if (pr || repo.head !== repo.base || !repo.headAncestor) return 'experiment';
  } else if (pr ? !pr.merged || pr.head !== repo.head || !pr.mergeAncestor : !repo.headAncestor) {
    return 'delivery';
  }
  if (ci.head !== repo.tip || ci.status !== 'success') return 'ci';
  if (task.tip !== repo.tip || !task.accepted || task.verdict !== 'pass'
      || !task.ran || task.ran !== task.test_tier) return 'acceptance';
  const paths = new Set(artifacts.map(a => a.path));
  if (paths.size !== artifacts.length || artifacts.some(a => a.blob !== a.currentBlob)
      || task.required.some(p => !paths.has(p))
      || (r.disposition === 'failed-experiment' && !task.required.length)) return 'artifact';
}

const statuses = { archived: 'ARCHIVED', active: 'ACTIVE', waiting: 'WAITING', settling: 'WAITING' };
function result(reason, sessionKey = null) {
  return { sessionKey, status: statuses[reason] ?? 'BLOCKED', reason };
}

export function inventory({ previous = [], current, now }) {
  if (!positive(now) || !Array.isArray(previous) || !Array.isArray(current)) throw Error('inventory');
  const groups = new Map();
  for (const [index, rows] of [previous, current].entries()) {
    for (const r of rows) {
      if (!identifiable(r)) return [result('invalid-identity')];
      const k = key(r);
      if (!groups.has(k)) groups.set(k, [[], []]);
      groups.get(k)[index].push(r);
    }
  }
  return [...groups].sort(([a],[b]) => a.localeCompare(b)).map(([k, [past, present]]) => {
    const block = reason => result(reason, k);
    if (past.length > 1 || present.length > 1) return block('duplicate');
    const [r] = present, [p] = past;
    if (!r) return block('missing');
    if (!['codex','claude-desktop','claude-cloud'].includes(r.provider)) return block('unsupported');
    if (!receipt(r) || (p && !receipt(p))) return block('invalid-receipt');
    if (now < r.observed || now - r.observed > 5 * minute) return block('stale');
    const reason = stop(r);
    if (reason) return block(reason);
    if (p && p.observed >= r.observed) return block('clock');
    if (!p || stop(p) || fingerprint(p) !== fingerprint(r)
        || r.observed - p.observed < 30 * minute) return block('settling');
    return { sessionKey: k, status: 'CANDIDATE', reason: r.provider === 'codex' ? 'review' : 'manual',
      disposition: r.disposition, operation: hash([k, r.turn]) };
  });
}

// Sandbox only. The adapter owns durable atomic reservation, conditional
// mutation and recovery. Never retry an uncertain write, even after restart.
export async function sandboxArchive(batch, sessionKey, adapter, clock = Date.now) {
  if (typeof sessionKey !== "string" || !/^[a-f0-9]{64}$/.test(sessionKey)) return result("invalid-identity");
  const blocked = reason => result(reason, sessionKey);
  try {
    const snapshot = structuredClone(batch);
    const plan = inventory({ ...snapshot, now: clock() }).find(x => x.sessionKey === sessionKey);
    if (!plan || plan.status !== 'CANDIDATE') return plan ?? result('missing');
    if (plan.reason !== 'review' || adapter.sandbox !== true || typeof adapter.restore !== 'function')
      return blocked('unsupported');
    const r = snapshot.current.find(x => key(x) === sessionKey);
    const { provider, session, turn, revision, repo, disposition, artifacts } = r;
    const target = Object.freeze({ provider, session, turn, revision, operation: plan.operation });
    const checkpoint = { ...target, repo, disposition, artifacts, taskId: r.task.id,
      reopen: 'Restore this exact provider session, verify the turn, then inspect the recorded tip.' };
    const read = async () => {
      const start = clock();
      const fresh = structuredClone(await adapter.read(target));
      const end = clock();
      if (!receipt(fresh) || fresh.observed < start || end < fresh.observed || end - start > minute
          || fresh.observed <= r.observed || key(fresh) !== sessionKey || fresh.turn !== turn)
        throw Error('read');
      return fresh;
    };
    const confirmed = fresh => fresh.updated <= fresh.observed && fresh.archived && fresh.updated >= r.updated
      && fingerprint({ ...fresh, archived: false, revision, updated: r.updated }) === fingerprint(r);
    if (await adapter.reserve(structuredClone(checkpoint)) !== true)
      return confirmed(await read()) ? blocked('archived') : blocked('reserved');
    const fresh = await read();
    if (confirmed(fresh)) return blocked('archived');
    if (stop(fresh) || fingerprint(fresh) !== fingerprint(r)) return blocked('changed');
    await adapter.archiveIfUnchanged(target, fingerprint(fresh));
    return confirmed(await read()) ? blocked('archived') : blocked('uncertain');
  } catch {
    return blocked('uncertain');
  }
}
export { receipt as validReceipt };
