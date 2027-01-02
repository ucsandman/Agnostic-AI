#!/usr/bin/env node
'use strict';
// Offline preview only. No GitHub client or write mode.
const { parseArgs } = require('node:util');
const fs = require('node:fs');
try {
  const { positionals } = parseArgs({ allowPositionals: true, options: {} });
  if (positionals.length !== 1) throw Error();
  const { repo, ref, evidence, old, next } = JSON.parse(fs.readFileSync(positionals[0], 'utf8'));
  if (typeof repo !== 'string' || !/^[\w-]+\/[\w-][\w.-]*$/.test(repo) ||
      typeof ref !== 'string' || !/^[a-f0-9]{40}$/.test(ref) ||
      ![old, next].every(s => typeof s === 'string' && s.length <= 350 && !/[\x00-\x1f]/.test(s)) ||
      !['package.json', 'README.md', 'core/templates/targets.json', 'core/cloud/export.json'].includes(evidence))
    throw Error();
  console.log(JSON.stringify({ status: 'dry-run', repo, ref, evidence, old, next }));
} catch {
  console.log(JSON.stringify({ error: 'Invalid offline preview. Metadata writes are disabled.' }));
  process.exitCode = 2;
}
