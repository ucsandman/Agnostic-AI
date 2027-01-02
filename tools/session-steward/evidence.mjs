import { verify } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

// Trust roots and lookup are supplied by the host, never deserialized from a batch.
// An independent collector signs the exact UTF-8 bytes of its JSON statement.
export function authenticate(row, authority) {
  try {
    const { provider, session, turn, observed } = row;
    const { payload, signature } = authority.lookup({ provider, session, turn, observed });
    if (authority.publicKey.type !== 'public' || authority.publicKey.asymmetricKeyType !== 'ed25519'
        || typeof payload !== 'string' || !Buffer.isBuffer(signature)
        || !verify(null, Buffer.from(payload), authority.publicKey, signature)) return null;
    const statement = JSON.parse(payload);
    const { version, receipt, manifest, poll, mutation } = statement;
    if (Object.keys(statement).length !== 5 || version !== 1 || !isDeepStrictEqual(receipt, row)
        || !Number.isSafeInteger(poll) || poll < 1 || !Object.hasOwn(statement, 'mutation')
        || (!row.archived && mutation !== null)) return null;
    const expected = row.artifacts.map(({ path, blob }) => ({ path, blob }));
    if (!expected.length || !isDeepStrictEqual(manifest, expected)
        || !isDeepStrictEqual(row.task.required, expected.map(a => a.path))) return null;
    return statement;
  } catch {
    return null;
  }
}
