import { pathToFileURL } from 'node:url';

export function example(now = Date.now()) {
  const base = 'a'.repeat(40), head = 'b'.repeat(40), tip = 'c'.repeat(40);
  const blob = 'd'.repeat(40);
  const row = {
    version: 1, provider: 'codex', session: 'demo', turn: 'turn-2', revision: 'rev-5',
    observed: now, updated: now - 3600000, runtime: 'ended', archived: false,
    personal: false, pinned: false, unread: false, activeTask: false, workers: false,
    decision: false, uniqueArtifacts: false, holds: [], disposition: 'shipped',
    repo: { owner: 'example', name: 'bets', path: 'projects/bets', base, head, tip,
      baseAncestor: true, headAncestor: false },
    tree: { error: false, noUpstream: false, unpushedCount: 0, goneCount: 0,
      dirtyCount: 0, untrackedCount: 0 },
    pr: { number: 7, head, merged: true, merge: tip, mergeAncestor: true },
    ci: { head: tip, status: 'success' },
    task: { id: 'big-bets', tip, verdict: 'pass', ran: 1, test_tier: 1,
      accepted: true, required: ['sealed.json'] },
    artifacts: [{ path: 'sealed.json', blob, currentBlob: blob }],
  };
  const earlier = structuredClone(row);
  earlier.observed -= 1800000;
  return { previous: [earlier], current: [row] };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(example()));
