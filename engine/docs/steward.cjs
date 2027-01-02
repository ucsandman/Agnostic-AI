#!/usr/bin/env node
'use strict';
// Only the installed renderer runs. Commit contents are data, never modules.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const { posix } = require('node:path');
const { render, capabilities, drivesHooks } = require('./targets-doc.cjs');

const registry = 'core/templates/targets.json';
const cloud = 'core/cloud/export.json';
const plugin = 'plugins/agnostic-harness/.claude-plugin/plugin.json';
const diagnostic = 'engine/hooks/post-edit-diagnostics.cjs';
const manifest = 'package.json';
const readme = 'README.md';
const matrix = 'docs/targets.md';
const guide = 'docs/cloud-harness.md';
// Never emit arbitrary manifest keys. Extend these lists only in the trusted installation.
const standardScripts = new Set('build dev lint start test typecheck'.split(' '));
const harnessScripts = new Set((
  'capture apply port port:check status status:open explain launch sync sync:check distill test:feedback ' +
  'cloud:build cloud:check docs:targets docs:check docs:audit test:docs merge merge:global dashboard harvest ' +
  'skills:consolidate skills:recommend setup:default dashclaw:up dashclaw:doctor dashclaw:setup dashclaw:status ' +
  'recall parity link link:check sync:rules doctor setup'
).split(' '));
const privateScript = /(?:^|[:._-])(?:private|internal|draft|secret|token|password)(?:$|[:._-])/i;
function runnable(scripts, key) {
  return Object.hasOwn(scripts, key) && typeof scripts[key] === 'string' && !!scripts[key].trim();
}
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20,
    env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } });

// The caller supplies independently verified GitHub facts. A local ref alone cannot prove freshness.
function verifyCheckout({ repo, branch, tip }, to) {
  if (!repo || !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) || !branch || branch === 'HEAD' ||
      !/^[\w][\w./-]*$/.test(branch) || tip !== to || !/^[a-f0-9]{40}$/.test(tip) ||
      process.env.GIT_DIR || process.env.GIT_WORK_TREE || process.env.GIT_GRAFT_FILE ||
      fs.existsSync(git('rev-parse', '--git-path', 'info/grafts').trimEnd()) ||
      git('rev-parse', '--show-prefix').trimEnd() !== '' ||
      git('rev-parse', '--is-inside-work-tree').trim() !== 'true') throw Error();
  const urls = ['https://github.com/', 'git@github.com:', 'ssh://git@github.com/']
    .flatMap(prefix => [prefix + repo, prefix + repo + '.git']);
  const origin = git('config', '--null', '--get-all', 'remote.origin.url').split('\0');
  if (origin.length !== 2 || !urls.includes(origin[0]) ||
      git('remote', 'get-url', '--all', 'origin').trimEnd() !== origin[0]) throw Error();
  const remote = 'refs/remotes/origin/' + branch;
  git('check-ref-format', remote);
  if (git('show-ref', '--verify', '--hash', remote).trim() !== tip) throw Error();
  // Enumeration skips dangling symbolic refs. Check the immediate target even when it is missing.
  const head = 'refs/remotes/origin/HEAD';
  try {
    if (git('symbolic-ref', '--quiet', '--no-recurse', head).trimEnd() !== remote) throw Error();
  } catch (err) {
    // Status 1 covers both missing and non-symbolic refs. Reject loose and packed direct refs.
    if (err.status !== 1 || fs.existsSync(git('rev-parse', '--git-path', head).trimEnd()) ||
        git('for-each-ref', '--format=%(refname)', head)) throw err;
  }
}

function snapshot(ref) {
  if (ref && (!/^[a-f0-9]{40}$/.test(ref) ||
      git('rev-parse', '--verify', ref + '^{commit}').trim() !== ref)) throw Error();
  const files = ref && new Set(git('ls-tree', '-rz', '--name-only', ref).split('\0'));
  function has(path) {
    return files ? files.has(path) : fs.existsSync(path);
  }
  function read(path) {
    if (!has(path)) return '';
    return ref ? git('cat-file', 'blob', ref + ':' + path) : fs.readFileSync(path, 'utf8');
  }
  return { ref: ref || 'worktree', has, read, files, json: path => JSON.parse(read(path) || '{}') };
}

function inspect(tree, agnostic, description, flags = [], releaseVersion) {
  const { ref, has, read, json } = tree;
  const facts = [], findings = [];
  const fact = (file, data) => facts.push({ file, ref, ...data });
  function issue(file, source, reason, proposal, line, confidence = 'high') {
    findings.push({ file, ref, source, reason, proposal, confidence, line });
  }
  const pkg = json(manifest);
  const declared = pkg.scripts || {};
  const scripts = Object.keys(declared).filter(k =>
    (standardScripts.has(k) || (agnostic && harnessScripts.has(k))) && runnable(declared, k)).sort();
  const version = v => typeof v === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v) ? v : null;
  if (has(manifest)) fact(manifest, { sourceVersion: version(pkg.version), scripts, private: !!pkg.private });
  const memory = 'packages/markdown-agent-memory/package.json';
  if (agnostic && has(memory)) {
    const sub = json(memory);
    fact(memory, { sourceVersion: version(sub.version), private: !!sub.private });
  }
  const defaults = new Map();
  for (const key of flags) {
    if (!/^[A-Z][A-Z0-9_]{0,48}$/.test(key)) throw Error();
    const value = json('flags.json')[key];
    defaults.set(key, typeof value === 'boolean' ? value : null);
    fact('flags.json', { flag: key, defaultEnabled: defaults.get(key) });
  }
  const doc = read(readme);
  if (!doc.trim()) issue(readme, '.', 'missing README', 'Add a short overview with verified entry points.');
  const targets = agnostic ? json(registry).targets : null;
  if (agnostic && !Array.isArray(targets)) throw Error();
  if (agnostic && !targets.length) issue(registry, '.', 'empty registry', 'Restore the configured targets.');
  if (agnostic) {
    const bundle = json(cloud);
    const cloudVersion = version(bundle.version);
    const writers = targets.filter(drivesHooks);
    const adapters = [...new Set(writers.map(t => t.adapter))].sort();
    fact(registry, { configured: targets.length, adapters,
      interceptionDeclarations: targets.filter(t => t.supports.toolInterception).length });
    for (const t of targets) {
      if ((t.hooksConfigFile || t.supports.toolInterception) &&
          (!drivesHooks(t) || !has('engine/harness/targets/' + t.adapter + '.cjs'))) {
        issue(registry, 'engine/harness/targets', 'missing hook writer', 'Reconcile adapter and supports for registry row ' + (targets.indexOf(t) + 1));
      }
    }
    if (render(targets) !== read(matrix)) issue(matrix, registry, 'stale matrix', 'Run npm run docs:targets.');
    let current = false;
    try { current = capabilities(doc, targets) === doc; } catch {
      issue(readme, registry, 'invalid capability markers', 'Restore one capabilities:start/end pair.');
    }
    if (!current) issue(readme, registry, 'stale capabilities', 'Run npm run docs:targets.');
    const roles = bundle.roles && typeof bundle.roles === 'object' && !Array.isArray(bundle.roles)
      ? Object.keys(bundle.roles).length : null;
    fact(cloud, { sourceVersion: cloudVersion, roles });
    if (roles === null) issue(cloud, cloud, 'unknown role inventory', 'Check the source roles mapping.');
    if (!cloudVersion) issue(cloud, cloud, 'unknown source version', 'Verify the export manifest before documenting a version.');
    else if (json(plugin).version !== cloudVersion)
      issue(plugin, cloud, 'export version mismatch', 'Run npm run cloud:build and verify cloud:check.');
    if (cloudVersion && !read(guide).includes('`' + cloudVersion + '`'))
      issue(guide, cloud, 'missing source bundle version', 'Verify the cloud evidence table and label source ' + cloudVersion);
    const flag = read(diagnostic).match(/^if \(process\.env\.POST_EDIT_DIAG_OFF === '1'\) process\.exit\(0\);$/m);
    if (!flag) issue(diagnostic, diagnostic, 'bypass condition changed', 'Review POST_EDIT_DIAG_OFF semantics.', undefined, 'review');
    if (flag) fact(diagnostic, { flag: 'POST_EDIT_DIAG_OFF', bypassValue: '1', defaultBypass: false });
  }
  function claims(file, text) {
    text.split(/\r?\n/).forEach((line, i) => {
      const warn = (source, reason, proposal, confidence) => issue(file, source, reason, proposal, i + 1, confidence);
      if (file === readme) {
        for (const m of line.matchAll(/\bnpm (?:run ([\w:.-]+)|((?:test|start))\b)/g)) {
          const cmd = (m[1] || m[2]).replace(/\.$/, '');
          if (!runnable(declared, cmd) && !(cmd === 'start' && !Object.hasOwn(pkg.scripts || {}, cmd) && has('server.js')))
            warn(manifest, 'missing npm script', 'Remove the invocation or replace it with a listed script.');
        }
        for (const m of line.matchAll(/\]\(([^\s#)]+)(?:#[^)]*)?\)/g)) {
          if (/^(?:\w+:|\/\/)/.test(m[1])) continue;
          const path = posix.normalize(m[1].replace(/^\//, '')).replace(/\/$/, '');
          if (path === '.' || path.startsWith('..')) continue;
          if (!has(path) && ![...(tree.files || [])].some(p => p.startsWith(path + '/')))
            warn('.', 'missing local link', 'Retarget the link to a tracked path.');
        }
        for (const m of line.matchAll(/\bnode ([\w./-]+\.[cm]?js)\b/g))
          if (!m[1].includes('..') && !has(posix.normalize(m[1])))
            warn('.', 'missing node entry point', 'Correct the script path or remove the command.');
      }
      for (const [name, value] of defaults) {
        const claim = line.match(new RegExp('\\b' + name + ' (?:is )?(enabled|disabled) by default', 'i'));
        if (claim && (claim[1].toLowerCase() === 'enabled') !== value)
          warn('flags.json', 'unsupported flag default', 'Remove the default claim or match the declared boolean.');
      }
      const released = line.match(/\b(?:latest release|released version) (?:is )?v?(\d+\.\d+\.\d+)\b/i);
      if (released && version(releaseVersion) && released[1] !== releaseVersion)
        warn(manifest, 'release mismatch', 'Use the supplied release version ' + releaseVersion + ' or link the release.');
      if (!agnostic) return;
      for (const m of line.matchAll(/\b(\d+) (targets|clients|hook adapters)\b/gi)) {
        const count = /hook/i.test(m[2]) ? facts.find(f => f.file === registry).adapters.length : targets.length;
        if (+m[1] !== count) warn(registry, 'inventory mismatch', 'Remove the count and refer to the generated target matrix.');
      }
      if (/\bidentically\b|all (?:clients|targets) (?:support|run) hooks/i.test(line))
        warn(registry, 'possible universal capability claim', 'Qualify by adapter and link the matrix.', 'review');
      if (/cloud.*(?:enforces|enforcement (?:works|is enabled)|installs live hooks)/i.test(line))
        warn(guide, 'unverified cloud enforcement', 'Describe instructions and preflight only. Check the live canary.', 'review');
    });
  }
  claims(readme, doc);
  if (description !== undefined) claims('github.description', description);
  return { facts, findings };
}

function audit(options, [from, to]) {
  verifyCheckout(options, to);
  const old = snapshot(from), head = snapshot(to);
  git('merge-base', '--is-ancestor', from, to);
  const { agnostic, description, release } = options;
  const released = release && snapshot(release);
  if (released) git('merge-base', '--is-ancestor', release, to);
  const before = inspect(old, agnostic, undefined, options.flag);
  const after = inspect(head, agnostic, description, options.flag, released && released.json(manifest).version);
  const changes = git('diff', '--no-ext-diff', '--no-renames', '--name-only', '-z', from, to, '--').split('\0').filter(Boolean);
  // Compare script bodies locally, emitting only public command names.
  const prior = old.json(manifest).scripts || {};
  const next = head.json(manifest).scripts || {};
  const names = result => result.facts.find(f => f.file === manifest)?.scripts || [];
  const commands = [...new Set([...names(before), ...names(after)])].sort()
    .filter(name => prior[name] !== next[name])
    .map(name => ({ name, change: !names(after).includes(name) ? 'removed' :
      names(before).includes(name) ? 'modified' : 'added', file: manifest, from, to }));
  const unlistedScriptsChanged = [...new Set([...Object.keys(prior), ...Object.keys(next)])].some(name =>
    !privateScript.test(name) && !names(before).includes(name) && !names(after).includes(name) &&
    (runnable(prior, name) || runnable(next, name)) && prior[name] !== next[name]);
  const manifestState = result => {
    const entry = result.facts.find(f => f.file === manifest);
    return entry && [entry.sourceVersion, entry.private];
  };
  const classes = new Set();
  for (const path of changes) {
    if (/(^|\/)(?:private|overlay|drafts?|tests?|fixtures?|internal|experimental|__tests__)(\/|\.)|\.(?:test|spec)\./i.test(path)) continue;
    if (agnostic && path === 'packages/markdown-agent-memory/package.json') classes.add('manifest');
    else if (path === manifest) {
      if (commands.length || unlistedScriptsChanged || JSON.stringify(manifestState(before)) !== JSON.stringify(manifestState(after)))
        classes.add('manifest');
    } else if (path === 'flags.json' && options.flag?.some(key => old.json(path)[key] !== head.json(path)[key])) {
      classes.add('defaults');
    } else if (agnostic && [registry, cloud, diagnostic].includes(path)) classes.add('contract');
    else if (path === readme || path.startsWith('docs/')) classes.add('documentation');
    else if (/^(?:src|lib|bin|app|engine|cli)\/(?!docs\/).*\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(path) ||
        /^(?:index|main|cli)\.[cm]?[jt]s$/.test(path)) classes.add('implementation');
  }
  const material = [...classes].some(c => c !== 'documentation');
  const report = { schema: 2, repo: options.repo, branch: options.branch, from, to, classes: [...classes].sort(), material,
    before: before.facts, priorFindings: before.findings, commands, unlistedScriptsChanged, ...after, release: null };
  if (release) {
    report.release = { ref: release, facts: inspect(released, agnostic, undefined, options.flag).facts, sameCommit: release === to };
  }
  report.review = material ? {
    ref: to, confidence: 'review', reason: 'Public surface candidates changed. Inspect the selected diff before making claims.',
    proposal: 'Compare the affected commands and contracts with README.md and the owner-provided description.'
  } : null;
  const newlyEnabled = after.facts.some(f => f.defaultEnabled &&
    !before.facts.some(b => b.flag === f.flag && b.defaultEnabled));
  if (classes.has('implementation') || classes.has('contract') || commands.length || unlistedScriptsChanged || newlyEnabled)
    report.prompt = 'Review the public diff at these commits for changed behavior. Propose minimal README and GitHub description edits only where needed, citing file and ref. Separate source from verified release. Exclude drafts, disabled features, private data and unproven enforcement. Return no change if uncertain.';
  verifyCheckout(options, to);
  return report;
}

function main() {
  const { values, tokens, positionals: [mode, ...refs] } = parseArgs({ tokens: true, allowPositionals: true, options: {
    repo: { type: 'string' }, branch: { type: 'string' }, tip: { type: 'string' },
    flag: { type: 'string', multiple: true }, agnostic: { type: 'boolean' }, release: { type: 'string' }, description: { type: 'string' }
  } });
  for (const key of ['repo', 'branch', 'tip', 'release'])
    if (tokens.filter(t => t.kind === 'option' && t.name === key).length > 1) throw Error();
  if (mode === 'audit' && refs.length === 2 && refs.every(Boolean) && values.release !== '')
    return audit(values, refs);
  if (mode === 'check' && !refs.length && !values.release) {
    const result = inspect(snapshot(), values.agnostic, values.description, values.flag);
    if (result.findings.some(f => f.confidence === 'high')) process.exitCode = 1;
    return { findings: result.findings };
  }
  throw Error();
}
try { console.log(JSON.stringify(main())); } catch {
  console.log(JSON.stringify({ error: 'Check origin, default branch, tip, full commit IDs, ancestry, repository root and source schemas.' }));
  process.exitCode = 2;
}
