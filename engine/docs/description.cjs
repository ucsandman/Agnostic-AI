#!/usr/bin/env node
'use strict';
// Standalone owner action. No scheduling, token handling or automatic retries.
const { execFileSync } = require('node:child_process');
const { parseArgs } = require('node:util');
const fs = require('node:fs');
function api(repo, ...args) {
  return JSON.parse(execFileSync('gh', ['api', '--hostname', 'github.com', 'repos/' + repo, ...args],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
}
let attempted = false;
try {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { apply: { type: 'boolean' } } });
  if (positionals.length !== 1) throw Error();
  const { repo, ref, evidence, old, next } = JSON.parse(fs.readFileSync(positionals[0], 'utf8'));
  if (typeof repo !== 'string' || !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
      typeof ref !== 'string' || !/^[a-f0-9]{40}$/.test(ref) ||
      ![old, next].every(s => typeof s === 'string' && s.length <= 350 && !/[\x00-\x1f]/.test(s)) ||
      !['package.json', 'README.md', 'core/templates/targets.json', 'core/cloud/export.json'].includes(evidence))
    throw Error();
  const rollback = { repo, ref, evidence, old: next, next: old };
  const plan = { repo, ref, evidence, old, next, rollback };
  if (!values.apply) {
    console.log(JSON.stringify({ status: 'dry-run', ...plan }));
  } else {
    const current = api(repo);
    if (current.full_name !== repo || (current.description ?? '') !== old ||
        !/^[\w.-]+$/.test(current.default_branch) ||
        api(repo + '/commits/' + current.default_branch).sha !== ref ||
        api(repo + '/contents/' + evidence + '?ref=' + ref, '--jq', '{path: .path}').path !== evidence) throw Error();
    if (old !== next) {
      attempted = true;
      api(repo, '--method', 'PATCH', '--raw-field', 'description=' + next);
    }
    const result = api(repo);
    if (result.full_name !== repo || (result.description ?? '') !== next) throw Error();
    console.log(JSON.stringify({ ...plan, status: attempted ? 'verified' : 'unchanged', readback: result.description ?? '' }));
  }
} catch {
  console.log(JSON.stringify({ error: attempted ? 'Write outcome uncertain. Read back before any retry or rollback.' :
    'Invalid plan, unavailable evidence, GitHub read error or precondition changed. No write attempted.' }));
  process.exitCode = 2;
}
