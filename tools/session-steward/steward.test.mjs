import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { example } from './example.mjs';
import { inventory, sandboxArchive } from './steward.mjs';
import { reconcileGit } from './git.mjs';

const now = 10000000;
// Test-only collector. Capture fixture snapshots separately from the batch under test.
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
function fixtureAuthority(batch, live, edit = () => {}) {
  const rows = structuredClone([...(batch.previous ?? []), ...batch.current]);
  return { publicKey, lookup({ observed }) {
    const receipt = rows.find(r => r.observed === observed) ?? { ...live?.state, observed };
    const statement = { version: 1, receipt, poll: observed < now ? 1 : 2,
      manifest: [{ path: 'sealed.json', blob: receipt.artifacts[0].blob }],
      mutation: receipt.archived ? { operation: live.operation, from: 'rev-5', to: receipt.revision } : null };
    edit(statement);
    const payload = JSON.stringify(statement);
    return { payload, signature: sign(null, Buffer.from(payload), privateKey) };
  } };
}
const evaluate = batch => inventory({ ...batch, now }, fixtureAuthority(batch))[0];
for (const [reason, change] of [
  ['artifact', r => r.artifacts[0].currentBlob = null],
  ['artifact', r => r.artifacts = []],
  ['delivery', r => r.pr.head = r.repo.base],
  ['delivery', r => { r.pr = null; r.repo.headAncestor = false; }],
  ['delivery', r => r.pr.mergeAncestor = false],
  ['delivery', r => r.pr.merged = false],
  ['ci', r => r.ci.head = r.repo.head],
  ['ci', r => r.ci.status = 'failure'],
  ['acceptance', r => r.task.ran = 0],
  ['acceptance', r => r.task.accepted = false],
  ['acceptance', r => r.task.verdict = 'insufficient_spec'],
  ['stale', r => r.observed -= 300001],
  ['lost', r => r.runtime = 'lost'],
  ['disposition', r => r.disposition = 'unknown'],
  ['experiment', r => r.disposition = 'failed-experiment'],
  ['invalid-receipt', r => delete r.unread],
  ['invalid-receipt', r => r.transcript = 'private'],
  ['unsupported', r => r.provider = 'other'],
  ['waiting', r => r.decision = true],
  ['settling', r => r.turn = 'new'],
  ['settling', r => r.repo.owner = 'other'],
  ['settling', r => r.observed--],
  ...['dirtyCount','untrackedCount','unpushedCount'].map(k => ['worktree', r => r.tree[k]++]),
  ...['pinned','unread','personal'].map(k => ['protected', r => r[k] = true]),
  ...['workers','activeTask'].map(k => ['active', r => r[k] = true]),
  ...['security','release','tests'].map(k => ['hold', r => r.holds.push(k)]),
]) test(reason + ' ' + change, () => {
  const batch = example(now);
  change(batch.current[0]);
  const row = inventory({ ...batch, now }).find(x => x.reason !== 'missing');
  assert.equal(row.reason, reason);
  assert.equal(row.operation, undefined);
});

test('duplicates, disappearance and exact timing', () => {
  const b = example(now);
  assert.equal(evaluate(b).status, 'CANDIDATE');
  assert.equal(evaluate({ current: b.current }).status, 'WAITING');
  assert.equal(evaluate({ ...b, current: [] }).reason, 'missing');
  for (const k of ['current','previous'])
    assert.equal(evaluate({ ...b, [k]: [...b[k], ...b[k]] }).reason, 'duplicate');
});

test('failed experiment needs a durable report and no change', () => {
  const b = example(now);
  for (const r of [...b.previous,...b.current]) {
    r.disposition = 'failed-experiment';
    r.pr = null;
    r.repo.head = r.repo.base;
    r.repo.headAncestor = true;
  }
  assert.equal(evaluate(b).disposition, 'failed-experiment');
  b.current[0].task.required = [];
  assert.equal(evaluate(b).reason, 'artifact');
});

function sandbox(edit) {
  const b = example(now);
  const { sessionKey, operation } = evaluate(b);
  const state = structuredClone(b.current[0]);
  const saved = new Map();
  const writes = [];
  const adapter = {
    sandbox: true,
    reserve(cp) {
      if (saved.has(cp.operation)) return false;
      saved.set(cp.operation, cp);
      return true;
    },
    read() { return { ...state, observed: now + 1 }; },
    archiveIfUnchanged(target) {
      assert.ok(saved.get(target.operation).reopen);
      writes.push(target);
      state.archived = true;
      state.updated = now + 1;
      state.revision = 'rev-6';
    },
    restore(target) {
      assert.equal(target.session, state.session);
      state.archived = false;
    },
  };
  const authority = fixtureAuthority(b, { state, operation }, edit);
  return { b, state, adapter, writes, operation, run: (clock = () => now + 1, mono) =>
    sandboxArchive(b, sessionKey, adapter, clock, authority, mono) };
}

test('exact identity, concurrent retry, read-back and recovery', async () => {
  const { run, writes, operation, adapter, state } = sandbox();
  const [a] = await Promise.all([run(),run()]);
  assert.equal(a.status, 'ARCHIVED');
  assert.equal((await run()).status, 'ARCHIVED');
  assert.deepEqual(writes, [{ provider: 'codex', session: 'demo', turn: 'turn-2', revision: 'rev-5', operation }]);
  adapter.restore(writes[0]);
  assert.equal((await run()).reason, 'reserved');
  assert.equal(state.archived, false);
  assert.equal(writes.length, 1);
});

test('changed, cached, protected or already archived fresh read cannot write', async () => {
  for (const delta of [{ session:'other' }, { turn:'other' }, { pinned:true }, { unread:true },
    { revision:'other' }, { archived:true }, { observed:now }]) {
    const { adapter, run, writes, state } = sandbox();
    adapter.read = () => ({ ...state, observed:now + 1, ...delta });
    assert.equal((await run()).status, 'BLOCKED');
    assert.equal(writes.length, 0);
  }
});

test('indeterminate delivery and wrong read-back never cause a second call', async () => {
  for (const fail of [true,false]) {
    const { adapter, run, writes, state } = sandbox();
    adapter.archiveIfUnchanged = target => {
      writes.push(target);
      if (fail) throw Error('private');
      state.archived = true;
      state.turn = 'wrong';
    };
    assert.equal((await run()).reason, 'uncertain');
    assert.equal((await run()).status, 'BLOCKED');
    assert.equal(writes.length, 1);
  }
});

test('Claude manual only and non-sandbox disabled', async () => {
  for (const provider of ['claude-cloud','claude-desktop','codex']) {
    const { b, adapter, writes } = sandbox();
    for (const r of [...b.current,...b.previous]) r.provider = provider;
    adapter.sandbox = provider !== 'codex';
    const plan = evaluate(b);
    assert.equal(plan.reason, provider === 'codex' ? 'review' : 'manual');
    assert.equal((await sandboxArchive(b, plan.sessionKey, adapter, () => now, fixtureAuthority(b))).reason, 'unsupported');
    assert.equal(writes.length, 0);
  }
});

test('stdin CLI rejects flags, redacts input and emits a dry run', () => {
  const run = (input, ...args) => {
    const proc = spawnSync(process.execPath, ['cli.mjs', ...args], {
      cwd: new URL('.', import.meta.url), encoding: 'utf8', input });
    assert.equal(proc.stderr, '');
    assert.doesNotMatch(proc.stdout, /private|sealed|demo/);
    return JSON.parse(proc.stdout);
  };
  const b = example();
  assert.equal(run(JSON.stringify(b)).rows[0].reason, 'unverified');
  assert.equal(run(JSON.stringify(b), '--archive').error, 'invalid-input');
  b.current[0].secret = 'private';
  assert.equal(run(JSON.stringify(b)).rows[0].status, 'BLOCKED');
  assert.equal(run('private').error, 'invalid-input');
});

test('real isolated git checkout, integration, dirty file and missing sealed blob', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'steward-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init','-q');
  git('remote','add','origin','https://github.com/example/bets.git');
  const commit = () => git('-c','user.name=Test','-c','user.email=test@example.invalid',
    'commit','--allow-empty','-qm','base');
  commit();
  const base = git('rev-parse','HEAD');
  writeFileSync(join(cwd,'sealed.json'), '{}');
  git('add','sealed.json');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
  const tip = git('rev-parse','HEAD');
  git('update-ref','refs/remotes/origin/main', tip);
  const b = example(now), r = b.current[0];
  Object.assign(r.repo, { base, head:tip, tip });
  r.pr = null;
  r.task.tip = r.ci.head = tip;
  r.artifacts[0].blob = git('rev-parse','HEAD:sealed.json');
  const binding = { ...r.repo, cwd, pushedHead:tip, integrationBranch:"main" };
  const check = () => reconcileGit(r, binding);
  assert.throws(check, /git evidence/); // A remote ref alone is not an upstream.
  git('branch','--set-upstream-to=origin/main');
  assert.throws(() => reconcileGit(r, { ...binding, integrationBranch: 'other' }));
  git('remote','set-url','origin','https://github.com/other/bets.git');
  assert.throws(check);
  git('remote','set-url','origin','https://github.com/example/bets.git');
  r.pr = { number: 7, head: tip, merged: true, merge: base, mergeAncestor: true };
  assert.throws(check);
  git('update-ref','refs/remotes/origin/integration', base);
  const unrelated = structuredClone(r);
  unrelated.repo.tip = base;
  assert.throws(() => reconcileGit(unrelated, { ...binding, tip: base, integrationBranch:'integration' }));
  r.pr = null;
  b.current = [check()];
  b.previous = [{ ...check(), observed:now - 1800000 }];
  assert.equal(evaluate(b).status, 'CANDIDATE');
  assert.throws(() => reconcileGit(r, { ...binding, owner:'wrong' }));
  r.artifacts[0].path = 'missing';
  assert.equal(check().artifacts[0].currentBlob, null);
  writeFileSync(join(cwd,'new'), 'untracked');
  assert.equal(check().tree.untrackedCount, 1);
});

test('Scout projection rejects unknown fields, binds snapshots and preserves retry key across revisions', async () => {
  const { fromScout } = await import('./bridge.mjs');
  const b = example(now);
  const r = b.current[0];
  const { uniqueArtifacts, holds, disposition, repo, tree, pr, ci, task, artifacts, ...thread } = r;
  thread.blocked = false;
  const { version, provider, session, turn, revision, observed } = r;
  const evidence = { version, provider, session, turn, revision, observed,
    uniqueArtifacts, holds, disposition, repo, tree, pr, ci, task, artifacts };
  assert.deepEqual(fromScout(thread, evidence), r);
  assert.throws(() => fromScout({ ...thread, title: 'private' }, evidence));
  assert.throws(() => fromScout(thread, { ...evidence, blocked: true }));
  assert.throws(() => fromScout({ ...thread, blocked: null }, evidence));
  const blocked = fromScout({ ...thread, blocked: true }, evidence);
  assert.equal(evaluate({ ...b, current: [blocked] }).reason, 'hold');
  for (const k of ['session','turn','revision','observed'])
    assert.throws(() => fromScout(thread, { ...evidence, [k]: 'other' }));
  const operation = evaluate(b).operation;
  r.revision = b.previous[0].revision = 'new';
  assert.equal(evaluate(b).operation, operation);
  r.turn = b.previous[0].turn = 'next';
  assert.notEqual(evaluate(b).operation, operation);
});

test('provider compare-and-set catches a turn arriving after fresh read', async () => {
  const { adapter, run, writes, state } = sandbox();
  adapter.archiveIfUnchanged = target => {
    state.turn = 'new';
    if (target.turn !== state.turn) throw Error('conflict');
    writes.push(target);
  };
  assert.equal((await run()).status, 'BLOCKED');
  assert.deepEqual(writes, []);
});

test('reservation, read and pre-write clocks must stay within both budgets', async () => {
  for (const phase of ['reserve','read']) {
    for (const [wallJump, monoJump] of [[-5000,0],[3600000,0],[0,60000],[0,-1]]) {
      const { adapter, run, writes } = sandbox();
      let wall = now + 10000, mono = 100;
      adapter.read = () => ({ ...example(now).current[0], observed: wall });
      const invoke = adapter[phase];
      adapter[phase] = (...args) => {
        wall += wallJump;
        mono += monoJump;
        return invoke(...args);
      };
      assert.equal((await run(() => wall, () => mono)).status, 'BLOCKED');
      assert.equal(writes.length, 0);
    }
  }
  const { adapter, run, writes } = sandbox();
  let wall = now + 299999;
  adapter.reserve = () => { wall++; return true; };
  adapter.read = () => example(wall).current[0];
  assert.equal((await run(() => wall)).status, 'BLOCKED');
  assert.equal(writes.length, 0);
});

test('signed archive confirmation requires the operation and an advancing revision', async () => {
  for (const change of [
    s => { s.mutation = null; },
    s => { s.mutation.operation = 'other'; },
    s => { s.mutation.from = 'rev-4'; },
    s => { s.mutation.to = 'rev-7'; },
    ...['rev-1','rev-5','opaque'].map(revision => s => {
      s.mutation.to = s.receipt.revision = revision;
    }),
  ]) {
    const { run, adapter, state, writes } = sandbox(s => {
      if (s.receipt.archived) change(s);
    });
    const write = adapter.archiveIfUnchanged;
    adapter.archiveIfUnchanged = (...args) => {
      write(...args);
      const sample = { receipt: state, mutation: {} };
      change(sample);
    };
    assert.equal((await run()).status, 'BLOCKED');
    assert.equal((await run()).status, 'BLOCKED');
    assert.equal(writes.length, 1);
  }
});

test('unsigned, forged, replayed and incomplete project evidence cannot qualify', () => {
  const b = example(now);
  const trusted = fixtureAuthority(b);
  const check = authority => inventory({ ...b, now }, authority)[0];
  assert.equal(check().reason, 'unverified');
  assert.equal(check({ ...trusted, publicKey:generateKeyPairSync('ed25519').publicKey }).reason, 'unverified');
  assert.equal(check({ ...trusted, lookup: q => ({ ...trusted.lookup(q), signature: Buffer.alloc(64) }) }).reason, 'unverified');
  for (const manifest of [[], [{ path:'other', blob:'d'.repeat(40) }], undefined])
    assert.equal(check(fixtureAuthority(b, null, s => { s.manifest = manifest; })).reason, 'unverified');
  assert.equal(check(fixtureAuthority(b, null, s => { s.poll *= 2; })).reason, 'gap');
  for (const r of [...b.previous,...b.current]) r.pr.number++;
  assert.equal(check(trusted).reason, 'unverified');
  for (const r of [...b.previous,...b.current]) {
    r.task.required = [];
    r.artifacts = [];
  }
  assert.equal(check().reason, 'artifact');
});

test('missed observation and false merge must reset eligibility', () => {
  const later = 100000000;
  const b = example(later);
  b.current[0].updated = b.previous[0].updated = 1;
  b.previous[0].observed = later - 86400000;
  assert.equal(inventory({ ...b, now:later })[0].reason, 'gap');
  for (const r of [b.current[0], b.previous[0]]) r.pr.merge = r.repo.base;
  assert.equal(inventory({ ...b, now:later })[0].reason, 'delivery');
});

test('fresh read also needs authenticated evidence before mutation', async () => {
  const { run, writes } = sandbox(s => {
    if (s.receipt.observed > now) s.manifest = [];
  });
  assert.equal((await run()).status, 'BLOCKED');
  assert.deepEqual(writes, []);
});
