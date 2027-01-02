#!/usr/bin/env node
'use strict';
/** ledger.cjs — one JSON file per task: owner, scope, status, notes. Usage: the task-checkpoint skill. */
const fs = require('fs');
const os = require('os');
const path = require('path');

const { replay, InvalidLoop } = require('./bounded-loop.cjs');
const { isDeepStrictEqual } = require('node:util');

const UNKNOWN = 'outcome is unknown; read the real target, then note --status in_progress --readback "<what it shows>"';
const LIVE = new Set(['claimed', 'in_progress', 'blocked', 'unknown']);
const SECRET = /\b(sk-[A-Za-z0-9_-]{20,}|[sr]k_live_[A-Za-z0-9]{16,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|AIza[A-Za-z0-9_-]{35}|npm_[A-Za-z0-9]{30,}|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,})|(?:password|passwd|secret|token|api[_-]?key)=\S{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|:\/\/[^\s:@/]+:[^\s@/]{8,}@|bearer\s+[A-Za-z0-9_.-]{20,}/i;

class Refused extends Error {}
const refuse = (m) => { throw new Refused(m); };

const dir = () => process.env.AGNOSTIC_TASK_DIR || path.join(os.homedir(), '.agnostic', 'cloud', 'tasks');
function fileOf(id) {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(id || '')) refuse('task id must be letters, digits, dot, dash or underscore');
  return path.join(dir(), `${id}.json`);
}
function load(id) {
  const file = fileOf(id);
  if (!fs.existsSync(file)) return null;
  let task;
  try { task = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return refuse('ledger file is unreadable; inspect it, do not overwrite it'); }
  if ('loop' in task || 'checkpoint' in task) {
    const { status, checkpoint } = replay(task);
    if (task.id !== id || task.status !== status || !isDeepStrictEqual(task.checkpoint, checkpoint))
      refuse('damaged loop checkpoint');
  }
  return task;
}
function readJson(file) {
  const value = JSON.parse(fs.readFileSync(clean(file, 'JSON file'), 'utf8'));
  clean(JSON.stringify(value), 'loop data');
  return value;
}
function save(task, isNew) {
  const file = fileOf(task.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (isNew) {
    // Exclusive create, so of two claims at the same moment only one succeeds.
    try { fs.writeFileSync(file, JSON.stringify(task, null, 2) + '\n', { mode: 0o600, flag: 'wx' }); } catch (err) {
      if (err.code === 'EEXIST') refuse('claimed by someone else a moment ago');
      throw err;
    }
    return task;
  }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(task, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(`${file}.tmp`, file);
  return task;
}
const clean = (text, what) => {
  if (!String(text || '').trim()) refuse(`${what} is required`);
  if (SECRET.test(text)) refuse(`${what} looks like it holds a secret; nothing was written`);
  return String(text).trim();
};
const PLACEHOLDER = new Set(['', 'tbd', 'tba', 'todo', 'pending', 'unverified', 'untested', 'not verified', 'not tested', 'not run', 'to be verified', 'n/a', 'na', 'none', 'unknown', 'done', 'ok', 'yes']);
/** Checks only the form of a proof; nothing here verifies what it says. */
const proof = (text, what) => {
  const said = clean(text, what);
  if (PLACEHOLDER.has(said.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))) refuse(`${what} is a placeholder; name the command and the line that proves it`);
  return said;
};
const present = (p) => { try { fs.lstatSync(p); return true; } catch (_) { return false; } };
/** Resolve links in the part of the path that exists, so a link cannot lead out of scope. */
function real(p) {
  let head = path.resolve(p);
  const tail = [];
  while (!present(head) && path.dirname(head) !== head) { tail.unshift(path.basename(head)); head = path.dirname(head); }
  if (!fs.existsSync(head)) refuse('path goes through a link whose target does not exist');
  return path.join(fs.realpathSync(head), ...tail);
}
const inside = (child, parent) => { const r = path.relative(parent, child); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };
/** Live, and still able to take writes: a closed bounded task can never be cancelled, so it must not hold its scope. */
const holds = (t) => LIVE.has(t.status) && !(t.loop && !t.checkpoint.next);
function refuseOverlap(task) {
  const roots = (t) => t.scope.map((s) => real(path.resolve(t.repo, s)));
  const mine = roots(task);
  for (const file of fs.readdirSync(dir())) {
    const id = path.basename(file, '.json');
    if (!file.endsWith('.json') || id === task.id) continue;
    let clash;
    let other;
    try {
      other = load(id);
      clash = other && other.owner !== task.owner && holds(other) && roots(other).find((o) => mine.some((m) => inside(m, o) || inside(o, m)));
    } catch (err) { refuse(`cannot compare scope with ${id}: ${err instanceof Refused || err instanceof InvalidLoop ? err.message : 'unreadable task'}`); }
    if (clash) refuse(`scope overlaps ${id}, held by ${other.owner}: ${clash}; agree with them or wait until it is done or cancelled`);
  }
}

function owned(id, owner) {
  const t = load(id) || refuse('no such task');
  if (t.owner !== owner) refuse(`owned by ${t.owner}`);
  if (t.loop && !t.checkpoint.next) refuse('loop closed');
  if (!LIVE.has(t.status)) refuse(`task is ${t.status} and takes no more writes`);
  return t;
}

const actions = {
  claim(id, a) {
    const owner = clean(a.owner, '--owner');
    const old = load(id);
    if (old && LIVE.has(old.status) && old.owner !== owner) refuse(`already claimed by ${old.owner}`);
    if (old && LIVE.has(old.status)) refuse('you already hold this task; use note');
    if (old) refuse(`task is ${old.status}; use a new id`);
    const repo = real(clean(a.repo, '--repo'));
    const scope = clean(a.scope, '--scope').split(',').map((s) => s.trim()).filter(Boolean);
    for (const s of scope) if (!inside(real(path.resolve(repo, s)), repo)) refuse(`scope leaves the repository: ${s}`);
    const task = { id, owner, repo, scope, status: 'claimed', notes: [] };
    if (Object.hasOwn(a, 'loop')) {
      task.loop = readJson(a.loop);
      Object.assign(task, replay(task));
    }
    save(task, true);
    // Compared after the write, so of two overlapping claims at the same moment at least one sees the other.
    try { refuseOverlap(task); } catch (err) { fs.unlinkSync(fileOf(id)); throw err; }
    return task;
  },
  record(id, a) {
    const t = owned(id, a.owner);
    if (!t.loop) refuse('bounded claim required');
    t.notes.push(readJson(a.receipt));
    return save(Object.assign(t, replay(t)));
  },
  check(id, a) {
    const t = owned(id, a.owner);
    if (t.status === 'unknown') refuse(UNKNOWN);
    const target = real(path.resolve(t.repo, clean(a.path, '--path')));
    if (!inside(target, t.repo) || !t.scope.some((s) => inside(target, real(path.resolve(t.repo, s))))) refuse('path is outside the claimed scope');
    return t;
  },
  note(id, a) {
    const t = owned(id, a.owner);
    if (t.loop) refuse('use record for bounded tasks');
    if (!['in_progress', 'blocked', 'unknown'].includes(a.status)) refuse('--status must be in_progress, blocked or unknown');
    if (t.status === 'unknown' && a.status !== 'unknown') {
      if (!a.readback) refuse(UNKNOWN);
      t.notes.push({ status: a.status, readback: proof(a.readback, '--readback') });
    } else t.notes.push({ status: a.status, text: clean(a.text, '--text') });
    t.status = a.status;
    return save(t);
  },
  done(id, a) {
    const t = owned(id, a.owner);
    if (t.loop) refuse('use record for bounded tasks');
    if (t.status === 'unknown') refuse(UNKNOWN);
    t.notes.push({ status: 'done', text: proof(a.evidence, '--evidence') });
    t.status = 'done';
    return save(t);
  },
  cancel(id, a) {
    const t = owned(id, a.owner);
    if (t.loop) refuse('use record for bounded tasks');
    t.notes.push({ status: 'cancelled', from: t.status, text: clean(a.text, '--text') });
    t.status = 'cancelled';
    return save(t);
  },
  show: (id) => load(id) || refuse('no such task'),
};

function run(argv) {
  const [action, id, ...rest] = argv;
  if (!Object.prototype.hasOwnProperty.call(actions, action)) refuse(`usage: ${Object.keys(actions).join('|')} <id> [--flag value]`);
  const a = {};
  for (let i = 0; i < rest.length; i += 2) a[String(rest[i]).replace(/^--/, '')] = rest[i + 1];
  if (action === 'claim' && rest.includes('--loop') && !a.loop) refuse('--loop needs a file');
  if (action !== 'record') return actions[action](id, a);
  // Serialize receipt writers across the read/replay/rename. Never steal a stale lock.
  const lock = fileOf(id) + '.record';
  try { fs.mkdirSync(lock); } catch { refuse('record unavailable, inspect task before retry'); }
  try { return actions.record(id, a); } finally { fs.rmdirSync(lock); }
}

if (require.main === module) {
  try { console.log(JSON.stringify(run(process.argv.slice(2)), null, 2)); } catch (err) {
    console.error(`REFUSED: ${err instanceof Refused || err instanceof InvalidLoop ? err.message : 'ledger error'}`);
    process.exit(2);
  }
}

module.exports = { run };
