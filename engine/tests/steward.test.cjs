'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');
const { render, capabilities } = require('../docs/targets-doc.cjs');
const root = path.resolve(__dirname, '../..');
const cli = path.join(root, 'engine/docs/steward.cjs');
const metadata = path.join(root, 'engine/docs/description.cjs');

function repo(t) {
  const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'docs-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('remote', 'add', 'origin', 'https://github.com/example/demo.git');
  git('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Fixture');
  function write(file, body) {
    const name = path.join(cwd, file);
    fs.mkdirSync(path.dirname(name), { recursive: true });
    fs.writeFileSync(name, typeof body === 'string' ? body : JSON.stringify(body));
  }
  function commit() {
    git('add', '.');
    git('commit', '-qm', 'fixture');
    const tip = git('rev-parse', 'HEAD');
    git('update-ref', 'refs/remotes/origin/main', tip);
    return tip;
  }
  function run(...args) {
    const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
    assert.equal(result.stderr, '');
    assert.doesNotMatch(result.stdout, /DO_NOT_OUTPUT/);
    return { status: result.status, ...JSON.parse(result.stdout) };
  }
  write('README.md', 'Run npm run build');
  write('package.json', { version: '1.0.0', scripts: { build: 'echo DO_NOT_OUTPUT' } });
  const from = commit();
  const compare = (base, to, ...args) => run(cli, 'audit', '--repo', 'example/demo', '--branch', 'main', '--tip', to, base, to, ...args);
  return { cwd, from, write, commit, run, git, compare, audit: (to, ...args) => compare(from, to, ...args) };
}

test('immutable inputs, no-op, private and draft exclusions, code review and stale commands', t => {
  const { from, audit, write, commit, run, compare } = repo(t);
  const clean = audit(from);
  assert.equal(clean.material, false);
  assert.deepEqual(clean.findings, []);
  assert.equal(audit('HEAD').status, 2);
  assert.equal(audit('a'.repeat(40)).status, 2);
  for (const file of ['overlay/secret.js', 'src/private/DO_NOT_OUTPUT.js', 'src/drafts/x.js', 'src/foo.test.js'])
    write(file, 'DO_NOT_OUTPUT');
  assert.equal(audit(commit()).prompt, undefined);
  write('src/index.js', 'DO_NOT_OUTPUT');
  const code = commit();
  assert.match(audit(code).prompt, /diff/);
  write('README.md', 'npm run gone\n[broken](gone.md)\nnode gone.js');
  const stale = commit();
  assert.equal(run(cli, 'check').status, 1);
  const report = compare(code, stale);
  assert.equal(report.prompt, undefined);
  assert.deepEqual(report.findings.map(x => x.line), [1, 2, 3]);
  write('README.md', 'npm run build');
  const fixed = commit();
  assert.deepEqual(audit(fixed).findings, []);
  assert.equal(audit(from).status, 2);
  assert.equal(compare(code, stale).status, 2);
  assert.deepEqual(compare(fixed, fixed).findings, []);
});

test('changed command implementation is visible without exposing values or private commands', t => {
  const { write, commit, audit } = repo(t);
  write('package.json', { scripts: { build: 'node DO_NOT_OUTPUT', 'private:DO_NOT_OUTPUT': 'hidden' } });
  const result = audit(commit());
  assert.deepEqual(result.commands.map(c => [c.name, c.change]), [['build', 'modified']]);
  assert.ok(result.prompt);
});

test('source, opt-in default and owner-specified release stay distinct', t => {
  const { from, audit, write, commit } = repo(t);
  write('flags.json', { PREVIEW: false, secret: 'DO_NOT_OUTPUT' });
  const opts = ['--flag', 'PREVIEW', '--release', from];
  assert.equal(audit(commit(), ...opts).prompt, undefined);
  write('package.json', { version: '2.0.0', scripts: { launch: 'DO_NOT_OUTPUT' } });
  write('README.md', 'Latest release v2.0.0\nPREVIEW enabled by default');
  const report = audit(commit(), ...opts);
  assert.equal(report.release.facts[0].sourceVersion, '1.0.0');
  assert.equal(report.facts[0].sourceVersion, '2.0.0');
  assert.equal(report.facts[1].defaultEnabled, false);
  assert.deepEqual(report.findings.map(f => f.reason), ['release mismatch', 'unsupported flag default']);
  assert.ok(report.prompt);
});

test('capability writer preserves prose, rejects duplicate markers and catches drift', t => {
  const { write, commit, compare } = repo(t);
  const targets = [require('../../core/templates/targets.json').targets.find(t => t.id === 'cursor')];
  const prose = 'My prose\n<!-- capabilities:start -->\n<!-- capabilities:end -->\nFooter';
  const doc = capabilities(prose, targets);
  assert.equal(capabilities(doc, targets), doc);
  assert.ok(doc.startsWith('My prose') && doc.endsWith('Footer'));
  assert.throws(() => capabilities(doc + prose, targets));
  write('README.md', doc);
  write('core/templates/targets.json', { targets });
  write('engine/harness/targets/cursor.cjs', 'throw Error("never execute")');
  write("engine/hooks/post-edit-diagnostics.cjs", "if (process.env.POST_EDIT_DIAG_OFF === '1') process.exit(0);");
  write('docs/targets.md', render(targets));
  write('docs/cloud-harness.md', '`0.1.1`');
  write('core/cloud/export.json', { version: '0.1.1', roles: {} });
  write('plugins/agnostic-harness/.claude-plugin/plugin.json', { version: '0.1.1' });
  const base = commit();
  const audit = to => compare(base, to, '--agnostic');
  const clean = audit(base);
  assert.deepEqual(clean.findings, []);
  assert.equal(clean.facts.find(f => f.file === 'core/cloud/export.json').roles, 0);
  write('core/cloud/export.json', {});
  const unknown = audit(commit());
  const bundle = unknown.facts.find(f => f.file === 'core/cloud/export.json');
  assert.equal(bundle.roles, null);
  assert.equal(bundle.sourceVersion, null);
  assert.deepEqual(unknown.findings.map(f => f.reason), ['unknown role inventory', 'unknown source version']);
  assert.ok(unknown.findings.every(f => !f.proposal.includes('null')));
  write('core/cloud/export.json', { version: '0.1.1', roles: {} });
  targets[0].supports.toolInterception = true;
  delete targets[0].hooksConfigFile;
  write('core/templates/targets.json', { targets });
  write('README.md', doc + '\nClients work identically. Cloud enforces guards.');
  const report = compare(base, commit(), '--agnostic', '--description', '20 targets');
  assert.deepEqual(report.findings.map(x => x.reason), ['missing hook writer', 'stale matrix',
    'stale capabilities', 'possible universal capability claim', 'unverified cloud enforcement', 'inventory mismatch']);
});

test('repository identity, default branch and independently supplied tip must agree', t => {
  const { from, audit, run, git } = repo(t);
  const report = audit(from);
  assert.deepEqual([report.schema, report.repo, report.branch, report.to], [2, 'example/demo', 'main', from]);
  assert.equal(run(cli, 'audit', from, from).status, 2);
  const check = (branch, tip) => run(cli, 'audit', '--repo', 'example/demo', '--branch', branch, '--tip', tip, from, from);
  assert.equal(check('main', '1'.repeat(40)).status, 2);
  assert.equal(audit(from, '--repo', 'example/demo').status, 2);
  git('update-ref', 'refs/remotes/origin/side', from);
  assert.equal(check('side', from).status, 2);
  assert.equal(check('main~0', from).status, 2);
  for (const url of ['https://github.com/other/demo.git', 'https://github.com.example.org/example/demo',
    'https://DO_NOT_OUTPUT@github.com/example/demo', 'git@github.com:example/demo-fork.git']) {
    git('remote', 'set-url', 'origin', url);
    assert.equal(audit(from).status, 2);
  }
  git('remote', 'set-url', 'origin', 'git@github.com:example/demo.git');
  assert.deepEqual(audit(from), report);
  git('remote', 'set-url', '--add', 'origin', 'https://github.com/other/demo.git');
  assert.equal(audit(from).status, 2);
});

test('origin HEAD may be absent but never dangling, indirect or a direct commit', t => {
  const { from, audit, git } = repo(t);
  const head = 'refs/remotes/origin/HEAD';
  git('symbolic-ref', head, 'refs/remotes/origin/other');
  assert.equal(audit(from).status, 2);
  git('symbolic-ref', 'refs/remotes/origin/other', 'refs/remotes/origin/main');
  assert.equal(audit(from).status, 2);
  git('symbolic-ref', '--delete', head);
  assert.equal(audit(from).status, 0);
  git('update-ref', head, from);
  assert.equal(audit(from).status, 2);
  git('pack-refs', '--all');
  assert.equal(audit(from).status, 2);
});

test('divergent cursor and release are rejected, unchanged tip still reports stale scripts', t => {
  const { from, write, commit, git, compare } = repo(t);
  write('README.md', 'side');
  const side = commit();
  git('checkout', '-qb', 'other', from);
  write('README.md', 'npm run build\nnpm test\nnpm run missing\nnpm run custom\nDO_NOT_OUTPUT');
  write('package.json', { version: '0.0.0', scripts: {
    build: '  ', test: 1, custom: 'echo DO_NOT_OUTPUT', 'auth:DO_NOT_OUTPUT': 'echo private'
  } });
  const tip = commit();
  assert.equal(compare(side, tip).status, 2);
  assert.equal(compare(from, tip, '--release', side).status, 2);
  const result = compare(tip, tip, '--flag', 'PREVIEW');
  assert.equal(result.material, false);
  assert.equal(result.prompt, undefined);
  assert.equal(result.facts[0].sourceVersion, '0.0.0');
  assert.equal(result.facts[1].defaultEnabled, null);
  assert.equal(result.release, null);
  assert.deepEqual(result.findings.map(f => f.line), [1, 2, 3]);
  assert.deepEqual(compare(from, tip).commands.map(c => c.name), ['build']);
  write('.git/info/grafts', tip + ' ' + side + '\n');
  assert.equal(compare(side, tip).status, 2);
});

test('moving the tracking ref while reading data discards the report', t => {
  const { from, write, commit, run } = repo(t);
  write('README.md', 'new');
  const tip = commit();
  write('move.cjs', `
    const cp = require('node:child_process');
    const exec = cp.execFileSync;
    cp.execFileSync = (cmd, args, opts) => {
      if (args.includes('diff')) exec('git', ['update-ref', 'refs/remotes/origin/main', '${from}']);
      return exec(cmd, args, opts);
    };`);
  const result = run('--require', './move.cjs', cli, 'audit', '--repo', 'example/demo',
    '--branch', 'main', '--tip', tip, from, tip);
  assert.equal(result.status, 2);
  assert.equal(result.facts, undefined);
});

test('description preview cannot invoke GitHub through flags or plan configuration', t => {
  const { cwd, from, write, run } = repo(t);
  write('plan.json', { repo: 'example/demo', ref: from, evidence: 'README.md', old: 'Old', next: 'New', apply: true });
  write('fake.cjs', `
    require('node:child_process').execFileSync = () => {
      require('node:fs').writeFileSync('calls', 'called');
      throw Error();
    };`);
  const invoke = (...args) => run('--require', './fake.cjs', metadata, 'plan.json', ...args);
  assert.equal(invoke().status, 'dry-run');
  assert.equal(invoke('--apply').status, 2);
  assert.equal(invoke('--config', 'plan.json').status, 2);
  assert.ok(!fs.existsSync(path.join(cwd, 'calls')));
});

test('unlisted scripts prompt for review without exposing their names, private scripts stay excluded', t => {
  const { audit, write, commit } = repo(t);
  const scripts = { build: 'echo DO_NOT_OUTPUT', 'private:DO_NOT_OUTPUT': 'local' };
  write('package.json', { version: '1.0.0', scripts });
  assert.equal(audit(commit()).material, false);
  scripts['auth:DO_NOT_OUTPUT'] = 'echo DO_NOT_OUTPUT';
  write('package.json', { version: '1.0.0', scripts });
  const changed = audit(commit());
  assert.equal(changed.unlistedScriptsChanged, true);
  assert.deepEqual(changed.commands, []);
  assert.ok(changed.material && changed.prompt);
});
