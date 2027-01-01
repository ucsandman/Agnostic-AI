#!/usr/bin/env node
'use strict';
/**
 * lock.cjs — does this export match its lock, byte for byte?
 *
 *   node lock.cjs [--root <plugin dir>] [--expect <sha256 of harness.lock.json>]
 *
 * Without --expect the files are only shown to agree with a lock beside them,
 * which an editor of both could forge. The digest must come from somewhere else
 * (the environment's setup script or the startup prompt) to prove the version.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const LOCK = 'harness.lock.json';
// LF-normalised, so a Windows checkout with autocrlf verifies the same version.
const sha = (buf) => crypto.createHash('sha256').update(String(buf).replace(/\r\n/g, '\n')).digest('hex');
// Claude Code writes these markers into a plugin it loads or replaces. Nothing here reads or runs them.
const CLIENT_MARKER = /^(\.in_use\/\d+|\.orphaned_at)$/;
const hashFile = (file) => sha(fs.readFileSync(file, 'utf8'));

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(base, full).split(path.sep).join('/');
    // A link could point anywhere, so it is listed as itself and never followed.
    if (e.isDirectory()) walk(full, base, out);
    else out.push({ rel, link: e.isSymbolicLink() });
  }
  return out;
}

/** Flags with a value (`--x y` or `--x=y`) and bare switches. Anything else throws: a mistyped pin must not be ignored. */
function parseArgs(argv, valued, switches = []) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const [, name, inline] = argv[i].match(/^--([a-z-]+)(?:=([\s\S]*))?$/) || [];
    if (!name || name in out || !(valued.includes(name) || (switches.includes(name) && inline === undefined))) throw new Error('unknown or repeated argument');
    out[name] = switches.includes(name) ? true : inline !== undefined ? inline : (argv[++i] || '');
  }
  return out;
}

function verify(root, expect) {
  const problems = [];
  const lockFile = path.join(root, LOCK);
  let lock;
  let digest = null;
  try {
    digest = hashFile(lockFile);
    lock = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
  } catch (err) {
    return { ok: false, pinned: false, digest, problems: [`lock missing or unreadable (${err.code || 'invalid JSON'})`] };
  }
  const files = lock && typeof lock.files === 'object' && lock.files ? lock.files : {};
  if (!Object.keys(files).length) problems.push('lock lists no files');
  if (expect !== undefined && expect !== null) {
    if (!/^[0-9a-f]{64}$/.test(expect)) problems.push('expected digest is not a sha256');
    else if (expect !== digest) problems.push(`lock digest ${digest.slice(0, 12)} does not match the expected ${expect.slice(0, 12)}`);
  }
  const seen = new Set();
  for (const { rel, link } of walk(root)) {
    if (rel === LOCK || (!link && CLIENT_MARKER.test(rel))) continue;
    seen.add(rel);
    if (link) problems.push(`symbolic link: ${rel}`);
    else if (!Object.prototype.hasOwnProperty.call(files, rel)) problems.push(`file not in lock: ${rel}`);
    else if (hashFile(path.join(root, rel)) !== files[rel]) problems.push(`changed: ${rel}`);
  }
  for (const rel of Object.keys(files)) if (!seen.has(rel)) problems.push(`missing: ${rel}`);
  return { ok: !problems.length, pinned: Boolean(expect) && !problems.length, digest, name: lock.name, version: lock.version, problems };
}

if (require.main === module) {
  let a;
  try { a = parseArgs(process.argv.slice(2), ['root', 'expect']); } catch (err) { console.error(err.message); process.exit(1); }
  const r = verify(path.resolve(a.root || path.join(__dirname, '..')), a.expect);
  console.log(JSON.stringify(r, null, 2));
  process.exit(r.ok ? 0 : 1);
}

module.exports = { LOCK, sha, hashFile, walk, parseArgs, verify };
