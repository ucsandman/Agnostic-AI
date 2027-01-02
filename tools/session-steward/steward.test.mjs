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
const evaluate = batch => inventory({ ...batch, now })[0];
for (const [reason, change] of [
  ['artifact', r => r.artifacts[0].currentBlob = null],
  ['artifact', r => r.artifacts = []],
  ['delivery', r => r.pr.head = r.repo.base],
  ['delivery', r => r.pr = null],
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

function sandbox() {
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
    },
    restore(target) {
      assert.equal(target.session, state.session);
      state.archived = false;
    },
  };
  return { b, state, adapter, writes, operation, run: () => sandboxArchive(b, sessionKey, adapter, () => now + 1) };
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
    assert.equal((await run()).status, delta.archived ? 'ARCHIVED' : 'BLOCKED');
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
    assert.equal((await sandboxArchive(b, plan.sessionKey, adapter, () => now)).reason, 'unsupported');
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
  assert.equal(run(JSON.stringify(b)).rows[0].status, 'CANDIDATE');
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
  writeFileSync(join(cwd,'sealed.json'), '{}');
  git('add','sealed.json');
  git('-c','user.name=Test','-c','user.email=test@example.invalid','commit','-qm','fixture');
  const tip = git('rev-parse','HEAD');
  git('update-ref','refs/remotes/origin/main', tip);
  const b = example(now), r = b.current[0];
  Object.assign(r.repo, { base:tip, head:tip, tip });
  r.pr = null;
  r.task.tip = r.ci.head = tip;
  r.artifacts[0].blob = git('rev-parse','HEAD:sealed.json');
  const binding = { ...r.repo, cwd, pushedHead:tip };
  const check = () => reconcileGit(r, binding);
  b.current = [check()];
  b.previous = [{ ...check(), observed:now - 1800000 }];
  assert.equal(evaluate(b).status, 'CANDIDATE');
  assert.throws(() => reconcileGit(r, { ...binding, owner:'wrong' }));
  r.artifacts[0].path = 'missing';
  assert.equal(check().artifacts[0].currentBlob, null);
  writeFileSync(join(cwd,'new'), 'untracked');
  assert.equal(check().tree.untrackedCount, 1);
});

test('Scout projection strips text, binds snapshots and preserves retry key across revisions', async () => {
  const { fromScout } = await import('./bridge.mjs');
  const b = example(now);
  const r = b.current[0];
  assert.deepEqual(fromScout({ ...r, title: 'private' }, r), r);
  for (const k of ['session','turn','revision','observed'])
    assert.throws(() => fromScout(r, { ...r, [k]: 'other' }));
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
