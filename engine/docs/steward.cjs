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
const privateScript = /(?:^|[:._-])(?:private|internal|draft|secret|token|password)(?:$|[:._-])/i;
const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,63}$/;
const git = (...args) => execFileSync('git', ['--no-replace-objects', ...args],
  { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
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
  const scripts = Object.keys(pkg.scripts || {}).filter(k => identifier.test(k) && !privateScript.test(k) &&
    typeof pkg.scripts[k] === 'string' && pkg.scripts[k].trim()).sort();
  const version = v => /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v) ? v : null;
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
  const targets = agnostic ? json(registry).targets || [] : null;
  if (agnostic && !targets.length) issue(registry, '.', 'empty registry', 'Restore the configured targets.');
  const cloudVersion = agnostic && version(json(cloud).version);
  if (agnostic) {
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
    fact(cloud, { sourceVersion: cloudVersion, roles: Object.keys(json(cloud).roles || {}).length });
    if (!cloudVersion || json(plugin).version !== cloudVersion)
      issue(plugin, cloud, 'export version mismatch', 'Run npm run cloud:build and verify cloud:check.');
    if (!read(guide).includes('`' + cloudVersion + '`'))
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
          if (!Object.hasOwn(pkg.scripts || {}, cmd) && !(cmd === 'start' && has('server.js')))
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
  const old = snapshot(from), head = snapshot(to);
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
  const classes = new Set();
  for (const path of changes) {
    if (/(^|\/)(?:private|overlay|drafts?|tests?|fixtures?|internal|experimental|__tests__)(\/|\.)|\.(?:test|spec)\./i.test(path)) continue;
    if (agnostic && path === 'packages/markdown-agent-memory/package.json') classes.add('manifest');
    else if (path === manifest) {
      if (commands.length || JSON.stringify(before.facts.find(f => f.file === manifest)) !== JSON.stringify(after.facts.find(f => f.file === manifest)))
        classes.add('manifest');
    } else if (path === 'flags.json' && options.flag?.some(key => old.json(path)[key] !== head.json(path)[key])) {
      classes.add('defaults');
    } else if (agnostic && [registry, cloud, diagnostic].includes(path)) classes.add('contract');
    else if (path === readme || path.startsWith('docs/')) classes.add('documentation');
    else if (/^(?:src|lib|bin|app|engine|cli)\/(?!docs\/).*\.(?:[cm]?[jt]sx?|py|go|rs)$/.test(path) ||
        /^(?:index|main|cli)\.[cm]?[jt]s$/.test(path)) classes.add('implementation');
  }
  const material = [...classes].some(c => c !== 'documentation');
  const report = { schema: 1, from, to, classes: [...classes].sort(), material,
    before: before.facts, priorFindings: before.findings, commands, ...after, release: null };
  if (release) {
    report.release = { ref: release, facts: inspect(released, agnostic, undefined, options.flag).facts, sameCommit: release === to };
  }
  report.review = material ? {
    ref: to, confidence: 'review', reason: 'Public surface candidates changed. Inspect the selected diff before making claims.',
    proposal: 'Compare the affected commands and contracts with README.md and the owner-provided description.'
  } : null;
  const newlyEnabled = after.facts.some(f => f.defaultEnabled &&
    !before.facts.some(b => b.flag === f.flag && b.defaultEnabled));
  if (classes.has('implementation') || classes.has('contract') || commands.length || newlyEnabled)
    report.prompt = 'Review the public diff at these commits for changed behavior. Propose minimal README and GitHub description edits only where needed, citing file and ref. Separate source from verified release. Exclude drafts, disabled features, private data and unproven enforcement. Return no change if uncertain.';
  return report;
}

function main() {
  const { values, positionals: [mode, ...refs] } = parseArgs({ allowPositionals: true, options: {
    flag: { type: 'string', multiple: true }, agnostic: { type: 'boolean' }, release: { type: 'string' }, description: { type: 'string' }
  } });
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
  console.log(JSON.stringify({ error: 'Check arguments, full commit IDs, release ancestry, repository root and source schemas.' }));
  process.exitCode = 2;
}
