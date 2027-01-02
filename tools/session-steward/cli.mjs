import { readFileSync } from 'node:fs';
import { inventory } from './steward.mjs';

try {
  if (process.argv.length !== 2) throw Error('arguments');
  const batch = JSON.parse(readFileSync(0, 'utf8'));
  const rows = inventory({ ...batch, now: Date.now() });
  console.log(JSON.stringify({ version: 1, dryRun: true, rows }));
} catch {
  console.log(JSON.stringify({ version: 1, dryRun: true, error: 'invalid-input' }));
  process.exitCode = 2;
}
