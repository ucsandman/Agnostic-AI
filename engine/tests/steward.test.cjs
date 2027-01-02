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
    return git('rev-parse', 'HEAD');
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
  return { cwd, from, write, commit, run, git, audit: (to, ...args) => run(cli, 'audit', from, to, ...args) };
}

test('immutable inputs, no-op, private and draft exclusions, code review and stale commands', t => {
  const { from, audit, write, commit, run } = repo(t);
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
  const report = run(cli, 'audit', code, stale);
  assert.equal(report.prompt, undefined);
  assert.deepEqual(report.findings.map(x => x.line), [1, 2, 3]);
  write('README.md', 'npm run build');
  const fixed = commit();
  assert.deepEqual(audit(fixed).findings, []);
  assert.deepEqual(audit(from), clean);
  assert.deepEqual(run(cli, 'audit', code, stale), report);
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
  const { write, commit, run } = repo(t);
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
  write('core/cloud/export.json', { version: '0.1.1' });
  write('plugins/agnostic-harness/.claude-plugin/plugin.json', { version: '0.1.1' });
  const base = commit();
  const audit = to => run(cli, 'audit', '--agnostic', base, to);
  assert.deepEqual(audit(base).findings, []);
  targets[0].supports.toolInterception = true;
  delete targets[0].hooksConfigFile;
  write('core/templates/targets.json', { targets });
  write('README.md', doc + '\nClients work identically. Cloud enforces guards.');
  const report = run(cli, 'audit', '--agnostic', base, commit(), '--description', '20 targets');
  assert.deepEqual(report.findings.map(x => x.reason), ['missing hook writer', 'stale matrix',
    'stale capabilities', 'possible universal capability claim', 'unverified cloud enforcement', 'inventory mismatch']);
});

test('description plan defaults offline, checks branch, isolates PATCH, verifies and reverses', t => {
  const { cwd, from, write, run } = repo(t);
  const plan = { repo: 'example/demo', ref: from, evidence: 'README.md', old: 'Old', next: 'New' };
  write('plan.json', plan);
  write('fake.cjs', `
    const fs = require('fs');
    const state = require('./state.json');
    require('child_process').execFileSync = (cmd, args) => {
      const [api, host, github, path, ...rest] = args;
      if (cmd !== 'gh' || api !== 'api' || host !== '--hostname' || github !== 'github.com') throw Error();
      fs.appendFileSync('calls', JSON.stringify(args)+'\\n');
      if (path.endsWith('/commits/master')) return JSON.stringify({sha: state.sha});
      if (path.includes('/contents/')) return JSON.stringify({path:'README.md'});
      if (path !== 'repos/example/demo') throw Error();
      if (rest.length && !state.ignore) state.description = rest[3].slice(12);
      return JSON.stringify({full_name:'example/demo', ...state, default_branch:'master'});
    };`);
  const invoke = (...args) => run('--require', './fake.cjs', metadata, 'plan.json', ...args);
  const state = { sha: from, description: 'Old' };
  write('state.json', state);
  assert.equal(invoke().status, 'dry-run');
  const calls = path.join(cwd, 'calls');
  assert.ok(!fs.existsSync(calls));
  write('state.json', { ...state, sha: 'b'.repeat(40) });
  assert.equal(invoke('--apply').status, 2);
  write('state.json', { ...state, description: 'Concurrent' });
  assert.equal(invoke('--apply').status, 2);
  write('state.json', state);
  const result = invoke('--apply');
  assert.equal(result.readback, 'New');
  const patches = fs.readFileSync(calls, 'utf8').trim().split('\n').map(row => JSON.parse(row)).filter(args => args.includes('PATCH'));
  assert.deepEqual(patches, [['api', '--hostname', 'github.com', 'repos/example/demo',
    '--method', 'PATCH', '--raw-field', 'description=New']]);
  write('state.json', { ...state, ignore: true });
  assert.match(invoke('--apply').error, /uncertain/);
  write('state.json', { ...state, description: 'New' });
  write('plan.json', result.rollback);
  assert.equal(invoke('--apply').readback, 'Old');
});
