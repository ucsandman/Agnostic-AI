import { validReceipt } from './steward.mjs';

// Normalized Scout projection only. Bind project evidence to the exact
// provider snapshot before combining it with the thread metadata.
export function fromScout(thread, evidence) {
  const { provider, session, turn, revision, updated, observed, runtime,
    archived, personal, pinned, unread, activeTask, workers, decision } = thread;
  if (provider !== 'codex' || thread.version !== 1 || evidence.version !== 1 ||
      !['provider','session','turn','revision','observed'].every(k => thread[k] === evidence[k]))
    throw Error('snapshot mismatch');
  const { uniqueArtifacts, holds, disposition, repo, tree, pr, ci, task, artifacts } = evidence;
  const row = structuredClone({ version: 1, provider, session, turn, revision, updated, observed,
    runtime, archived, personal, pinned, unread, activeTask, workers, decision, uniqueArtifacts,
    holds, disposition, repo, tree, pr, ci, task, artifacts });
  if (!validReceipt(row)) throw Error('invalid snapshot');
  return row;
}
