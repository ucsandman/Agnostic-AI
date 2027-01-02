import { createHash } from 'node:crypto';
import { authenticate } from './evidence.mjs';
import { isDeepStrictEqual } from 'node:util';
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

// All repository fields describe the same observation. Conservatively require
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
  } else if (repo.base === repo.head || !repo.headAncestor || (pr && (!pr.merged
      || pr.head !== repo.head || pr.merge === repo.base || !pr.mergeAncestor))) {
    return 'delivery';
  }
  if (ci.head !== repo.tip || ci.status !== 'success') return 'ci';
  if (task.tip !== repo.tip || !task.accepted || task.verdict !== 'pass'
      || !task.ran || task.ran !== task.test_tier) return 'acceptance';
  const paths = new Set(artifacts.map(a => a.path));
  if (!task.required.length || paths.size !== artifacts.length || artifacts.some(a => a.blob !== a.currentBlob)
      || task.required.some(p => !paths.has(p))) return 'artifact';
}

const statuses = { archived: 'ARCHIVED', active: 'ACTIVE', waiting: 'WAITING', settling: 'WAITING' };
function result(reason, sessionKey = null) {
  return { sessionKey, status: statuses[reason] ?? 'BLOCKED', reason };
}

export function inventory(batch, authority) {
  if (Object.keys(batch).some(k => !['previous','current','now'].includes(k))) throw Error('inventory');
  const { previous = [], current, now } = batch;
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
    if (reason && reason !== 'archived') return block(reason);
    if (reason === 'archived') return block(authenticate(r, authority) ? reason : 'unverified');
    if (p && p.observed >= r.observed) return block('clock');
    if (!p || stop(p) || fingerprint(p) !== fingerprint(r)
        || r.observed - p.observed < 30 * minute) return block('settling');
    if (r.observed - p.observed > 35 * minute) return block('gap');
    const before = authenticate(p, authority), after = authenticate(r, authority);
    if (!before || !after) return block('unverified');
    if (after.poll !== before.poll + 1) return block('gap');
    return { sessionKey: k, status: 'CANDIDATE', reason: r.provider === 'codex' ? 'review' : 'manual',
      disposition: r.disposition, operation: hash([k, r.turn]) };
  });
}

// Sandbox only. The adapter owns durable atomic reservation, conditional
// mutation and recovery. Never retry an uncertain write, even after restart.
export async function sandboxArchive(batch, sessionKey, adapter, clock = Date.now, authority, monotonic = () => performance.now()) {
  if (typeof sessionKey !== 'string' || !/^[a-f0-9]{64}$/.test(sessionKey)) return result('invalid-identity');
  const blocked = reason => result(reason, sessionKey);
  try {
    const started = clock(), origin = monotonic();
    let wall = started, elapsed = origin;
    const tick = () => {
      const next = clock(), sample = monotonic();
      if (!positive(started) || !positive(next) || !Number.isFinite(origin) || !Number.isFinite(sample)
          || next < wall || sample < elapsed || next - started >= minute || sample - origin >= minute)
        throw Error('expired');
      wall = next;
      elapsed = sample;
      return wall;
    };
    const snapshot = structuredClone(batch);
    const plan = inventory({ ...snapshot, now: started }, authority).find(x => x.sessionKey === sessionKey);
    if (!plan || plan.status !== 'CANDIDATE') return plan ?? result('missing');
    if (plan.reason !== 'review' || adapter.sandbox !== true || typeof adapter.restore !== 'function')
      return blocked('unsupported');
    const r = snapshot.current.find(x => key(x) === sessionKey);
    const { provider, session, turn, revision, repo, disposition, artifacts } = r;
    const target = Object.freeze({ provider, session, turn, revision, operation: plan.operation });
    const checkpoint = { ...target, repo, disposition, artifacts, taskId: r.task.id,
      reopen: 'Restore this exact provider session, verify the turn, then inspect the recorded tip.' };
    const deadline = Math.min(started + minute, r.observed + 5 * minute);
    const check = () => {
      const time = tick();
      if (time >= deadline || elapsed - origin >= deadline - started) throw Error('expired');
      return time;
    };
    const read = async () => {
      const start = check();
      const fresh = structuredClone(await adapter.read(target));
      const end = check();
      if (!receipt(fresh) || fresh.observed < start || end < fresh.observed || end - start > minute
          || fresh.observed <= r.observed || key(fresh) !== sessionKey || fresh.turn !== turn)
        throw Error('read');
      const proof = authenticate(fresh, authority);
      if (!proof) throw Error('unverified');
      check();
      return { fresh, mutation: proof.mutation };
    };
    const confirmed = ({ fresh, mutation }) => {
      const counter = value => /^rev-(0|[1-9][0-9]*)$/.test(value) ? BigInt(value.slice(4)) : -1n;
      return fresh.archived && fresh.updated <= fresh.observed && fresh.updated > r.updated
        && counter(revision) >= 0n && counter(fresh.revision) > counter(revision)
        && isDeepStrictEqual(mutation, { operation: target.operation, from: revision, to: fresh.revision })
        && fingerprint({ ...fresh, archived: false, revision, updated: r.updated }) === fingerprint(r);
    };
    check();
    const reserved = await adapter.reserve(structuredClone(checkpoint));
    check();
    const initial = await read();
    if (reserved !== true) return confirmed(initial) ? blocked('archived') : blocked('reserved');
    const { fresh } = initial;
    if (stop(fresh) || fingerprint(fresh) !== fingerprint(r) || !/^rev-(0|[1-9][0-9]*)$/.test(revision))
      return blocked('changed');
    const digest = fingerprint(fresh);
    check();
    await adapter.archiveIfUnchanged(target, digest, deadline);
    check();
    const final = await read();
    return confirmed(final) ? blocked('archived') : blocked('uncertain');
  } catch {
    return blocked('uncertain');
  }
}
export { receipt as validReceipt };
