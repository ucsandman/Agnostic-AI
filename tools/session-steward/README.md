# Session Steward

Run from the repository root with Node 18 or newer.

```sh
node tools/session-steward/example.mjs | node tools/session-steward/cli.mjs
node --test tools/session-steward/steward.test.mjs
```

The CLI reads one JSON batch on stdin and emits version 1 dry-run JSON. No flags or writes.
Exit 2 means invalid input. Inspect each row even on exit 0. The [example](example.mjs)
models Big Bets. One observation returns WAITING. The unsigned CLI example returns
BLOCKED with reason `unverified`. Only a host with independent signed evidence can obtain CANDIDATE. A missing sealed blob returns BLOCKED with reason `artifact`.

## Scout handoff

At each existing poll, pass the last complete private snapshot as `previous` and the new
one as `current`. Reset history on missing, incomplete or interrupted polls. The current
read must be at most five minutes old. Require consecutive signed poll numbers
and 30 to 35 minutes between observations. Use UTC epoch milliseconds. Save only restricted
metadata outside the checkout. Never supply titles, transcripts, credentials or command output.
The CLI returns SHA-256 keys for [provider, session] and, for candidates, [sessionKey, turn].
Treat these as private correlation IDs. A candidate authorizes no action.

Use the [v1 types](steward.d.mts) and runtime validator in [steward.mjs](steward.mjs).
The [Scout bridge](bridge.mjs) takes normalized Codex metadata and project evidence with
matching identity, revision and observation time. Supply exactly the two field
sets listed there. Map the mandatory boolean `blocked` to a provider hold.
Unknown fields or missing values fail closed. Use one authorized account per store.
Map native thread and latest turn IDs exactly. Revision must change on relevant activity.
Use LegCLI lifecycle states. Lost runtimes and unknown fields block. Never infer idle from
age. Exclude personal sessions before collection. Include every outstanding decision,
worker, owner, test, security and release hold, including [opening move](../../docs/opening-move.md)
stops. Do not feed Fleet transcript summaries to this tool.

Only trusted collectors may attest evidence. Resolve project-relative checkout keys via an
operator registry. Supply current forge tip, remote head, exact PR merge and required CI
for the integrated tip. Null PR means verified direct delivery or no change. For a full
checkout with current refs, [reconcileGit](git.mjs) verifies ancestry, status and regular
Git blob IDs at tip. Bind `integrationBranch` to the trusted target branch.
Require a matching GitHub HTTPS origin ending in `.git`, an exact tracking branch
head and ancestry from submitted head through the merge to the integrated tip.
Squash or rewritten histories without that ancestry block. Never select a directory from receipt data. Fail closed on lookup
errors. Keep [GitRadar](../gitradar/README.md) hazards even when the checkout looks clean.

Project the [Task Contract](../task-contract/README.md) run verdict and counts onto the
same tip. Independently verify all task conditions and list every required durable path
and expected blob. A failed experiment needs explicit acceptance of a no-change result
and a durable report. Any unique local artifact blocks.

## Evidence boundary

Pass a trusted authority separately to `inventory(batch, authority)`. Never take a key
or collector from stdin. The [verifier](evidence.mjs) requires a pinned Ed25519 public
key and a synchronous lookup by provider, session, turn and observation timestamp.
Return the original JSON string and detached signature Buffer over its UTF-8 bytes.
The signed v1 statement contains exactly `version`, `receipt`, positive integer `poll`,
`manifest` and `mutation`. Advance the counter even on failed polls.

The independent signer must derive the complete receipt from provider, forge, checkout
and acceptance records. Derive the nonempty ordered manifest of path and expected blob
pairs from the approved task independently of submitted artifacts. Require exact agreement.
Never sign caller assertions. No production signer or key is configured.

Use null mutation for unarchived reads. The sandbox requires a signed archived read with
`mutation` containing `operation`, `from` and `to` matching the reserved operation and
observed revision transition. Only increasing `rev-N` counters qualify. The adapter
must enforce the supplied absolute deadline atomically with the comparison and write.
A clock rollback, a minute elapsed on either clock, or stale evidence ends the attempt.

## Sandbox and recovery

The second command exercises an isolated Git fixture and fake provider. To qualify a
new adapter, replay those tests with disposable synthetic threads. Atomically reserve
the operation and persist the checkpoint before returning true. Read the full snapshot
again. Compare revision and evidence atomically with the archive, then read back the
same archived session and turn. Inject a new turn and a lost response. Verify at most
one write per turn across restarts. For uncertain results inspect the reservation and
read back before intervening. Restore by exact target, verify visibility and turn,
then reopen the recorded tip. Retain the reservation after restore.

No live provider is wired. Scout's native archive capabilities have not been tested here.
Claude desktop and cloud candidates require manual UI review. Local history listing does
not establish cloud state or provide a reversible archive. Keep adapters disabled without
documented conditional writes, recovery and read-back. No scheduler or room routing is installed.
