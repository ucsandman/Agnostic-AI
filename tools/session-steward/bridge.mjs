import { validReceipt } from './steward.mjs';

const shared = ['version','provider','session','turn','revision','observed'];
const metadata = [...shared, 'updated','runtime','archived','personal','pinned','unread',
  'activeTask','workers','decision','blocked'];
const project = [...shared, 'uniqueArtifacts','holds','disposition','repo','tree','pr','ci','task','artifacts'];
const exact = (value, keys) => value && Reflect.ownKeys(value).length === keys.length
  && keys.every(k => Object.hasOwn(value, k));

// Both inputs are normalized projections. Never silently drop a new safety field.
export function fromScout(thread, evidence) {
  if (!exact(thread, metadata) || !exact(evidence, project) || thread.provider !== 'codex'
      || typeof thread.blocked !== 'boolean' || !shared.every(k => thread[k] === evidence[k]))
    throw Error('snapshot mismatch');
  const { blocked, ...fields } = thread;
  const row = structuredClone({ ...fields, ...evidence });
  if (!validReceipt(row)) throw Error('invalid snapshot');
  if (blocked) row.holds.push('provider-blocked');
  return row;
}
