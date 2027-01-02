'use strict';
// Pure replay of one task's notes. No command execution, clock, or identity provider.
const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');

class InvalidLoop extends Error {}
function requireValid(ok, reason) {
  if (!ok) throw new InvalidLoop(reason);
}
function fields(value, names) {
  requireValid(value && typeof value === 'object' && !Array.isArray(value)
    && isDeepStrictEqual(Object.keys(value).sort(), names.split(' ').sort()), 'unexpected or missing loop fields');
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const hash = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const name = s => typeof s === 'string' && /^[a-z0-9][a-z0-9_.-]{0,80}$/.test(s);
const text = s => typeof s === 'string' && s.trim() !== '';
const positive = n => Number.isSafeInteger(n) && n > 0;

function replay({ id, repo, owner, scope, loop, notes }) {
  fields(loop, 'version goal base input verifier effects checks maxAttempts maxSeconds maxUnits unit');
  const { version, goal, base, input, verifier, effects, checks, maxAttempts, maxSeconds, maxUnits, unit } = loop;
  requireValid(version === 1 && text(goal) && typeof base === 'string' && /^[a-f0-9]{40}$/.test(base)
    && hash(input) && scope.length && effects === 'offline-only', 'invalid goal, base, input, scope or effects');
  requireValid(name(owner) && name(verifier) && owner !== verifier, 'distinct lowercase owner and verifier required');
  requireValid(Array.isArray(checks) && checks.length && checks.every(text)
    && new Set(checks).size === checks.length, 'declare distinct objective commands');
  requireValid([maxAttempts, maxSeconds, maxUnits].every(positive) && text(unit), 'invalid budget');

  let binding = digest([id, repo, scope, owner, version, goal, base, input, verifier, effects, checks,
    maxAttempts, maxSeconds, maxUnits, unit]);
  let seconds = 0, units = 0, reason = 'ready', status = 'claimed';
  for (const [index, r] of notes.entries()) {
    requireValid(status === 'claimed' || status === 'in_progress', 'loop closed');
    requireValid(r.binding === binding && r.attempt === index + 1, 'duplicate or stale receipt');
    if (r.effect === 'unknown' || r.effect === 'cancelled') {
      fields(r, 'binding attempt effect detail');
      requireValid(text(r.detail), 'stop detail required');
      reason = status = r.effect;
      binding = digest([binding, r.attempt, reason, r.detail]);
      continue;
    }
    fields(r, 'binding attempt effect seconds units candidate exits evidence review');
    requireValid(r.effect === 'offline-only' && positive(r.seconds) && positive(r.units), 'invalid effects or usage');
    seconds += r.seconds;
    units += r.units;
    requireValid(positive(seconds) && positive(units), 'usage overflow');
    requireValid(hash(r.candidate) && hash(r.evidence) && Array.isArray(r.exits)
      && r.exits.length === checks.length && r.exits.every(Number.isSafeInteger), 'invalid objective evidence');
    fields(r.review, 'by digest decision');
    const proof = digest([binding, r.attempt, r.effect, r.seconds, r.units, r.candidate, r.exits, r.evidence, r.review.decision]);
    const { by, decision } = r.review;
    requireValid(by === verifier && r.review.digest === proof && ['accept', 'reject'].includes(decision),
      'wrong verifier or evidence binding');
    binding = digest([proof, by, decision]);
    if (seconds > maxSeconds || units > maxUnits) {
      reason = 'exhausted';
      status = 'blocked';
    } else if (decision === 'accept' && r.exits.every(code => code === 0)) {
      reason = 'accepted';
      status = 'done';
    } else if (r.attempt >= maxAttempts || seconds >= maxSeconds || units >= maxUnits) {
      reason = 'exhausted';
      status = 'blocked';
    } else {
      reason = 'retry';
      status = 'in_progress';
    }
  }
  const next = status === 'claimed' || status === 'in_progress' ? notes.length + 1 : null;
  return { status, checkpoint: { binding, next, seconds, units, reason } };
}

module.exports = { replay, InvalidLoop };
