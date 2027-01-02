# Task checkpoint

A small ledger that says who owns what, which paths are in scope and what is proven. It lives in
`~/.agnostic/cloud/tasks/` (`AGNOSTIC_TASK_DIR` overrides it), never inside a repository.

`$H` is the plugin root (`${CLAUDE_PLUGIN_ROOT}`, or `../..` from this skill's folder).

```sh
node "$H/scripts/ledger.cjs" claim   <id> --owner <name> --repo <dir> --scope <path,path>
node "$H/scripts/ledger.cjs" check   <id> --owner <name> --path <file>
node "$H/scripts/ledger.cjs" note    <id> --owner <name> --status in_progress|blocked|unknown --text "<fact>"
node "$H/scripts/ledger.cjs" note    <id> --owner <name> --status in_progress --readback "<what the target shows>"
node "$H/scripts/ledger.cjs" done    <id> --owner <name> --evidence "<command and the line that proves it>"
node "$H/scripts/ledger.cjs" cancel  <id> --owner <name> --text "<where it stopped>"
node "$H/scripts/ledger.cjs" show    <id>
```

- Claim before you edit. A live claim by another owner is a stop, not something to overwrite. A claim
  whose scope overlaps another owner's live task is refused, whatever its id. Two that land together may both be refused.
- Run `check` before the first edit of each file. Out of scope exits 2: ask, do not widen the scope.
- `unknown` is for a tool call that timed out, was cut off or answered ambiguously. A task in `unknown`
  fails `check` and `done` until a note with `--readback` records what the real target shows.
- Evidence and readbacks such as `tbd`, `pending` or `done` are refused. This checks the form, not the truth.
- On cancellation, record where it stopped and leave the work as it is. A cancelled task takes no more writes.
- The ledger is a record, not a lock: it cannot stop a tool call. It is lost with the container, so put
  the same facts in the commit message or the pull request before you finish.
- Never write secrets, private data or transcript text into it.

## Optional bounded offline work

Before the first attempt, agree on a stable task ID, exact checkout and inputs, a separate
verifier and limits. Use a fresh claim with `--loop plan.json`. Example synthetic plan:

```json
{
  "version": 1, "goal": "Check the sum of two observations",
  "base": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "input": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "verifier": "peer", "effects": "offline-only", "checks": ["node sum.test.cjs"],
  "maxAttempts": 2, "maxSeconds": 10, "maxUnits": 5, "unit": "operations"
}
```

```sh
node "$H/scripts/ledger.cjs" claim sum --owner maker --repo . --scope src --loop plan.json
node "$H/scripts/ledger.cjs" show sum
node "$H/scripts/ledger.cjs" record sum --owner maker --receipt result.json
```

1. Replace the placeholders with the full Git SHA and SHA-256 of the input bytes. Use distinct
   lowercase role IDs. Copy objective commands from the approved task contract. Stop on unresolved
   specification. The ledger never runs commands, grants permissions, authenticates roles, checks
   Git or measures usage. Independently confirm all of these and enforce caps before doing work.
2. On resume use `show`, compare repo, scope, plan and inputs, and check the path as usual. Only
   `ready` or `retry` permits an attempt. If interrupted, inspect the target and recover any
   existing result first. For uncertainty record only `{binding,attempt,effect:"unknown",detail}`
   using the checkpoint binding and next attempt. Never repeat an ambiguous effect. Use
   `"cancelled"` for a deliberate stop. Both close this ID permanently.
3. Give the verifier the plan, checkpoint, exact candidate and evidence bytes. Independently
   check them. The receipt JSON has fields `binding`, `attempt` (checkpoint.next), `effect`
   ("offline-only"), `seconds` and `units` (positive integers for this attempt, round up),
   `candidate` and `evidence` (lowercase SHA-256), `exits` (one integer per command in order),
   and `review` with `by`, `decision` ("accept" or "reject") and `digest`. The verifier computes
   the lowercase SHA-256 of UTF-8 `JSON.stringify([binding,attempt,effect,seconds,units,candidate,exits,evidence,decision])`.
4. Use `record` instead of note/done/cancel. Exit zero means recorded. Read checkpoint.reason.
   All exits zero plus acceptance within limits closes as `accepted`. Otherwise retry only with
   all budgets remaining. Overruns close as `exhausted`. If refused or disconnected, read back
   before acting. A leftover .record directory requires operator inspection for an active writer.
   Preserve the task JSON and referenced evidence in approved durable storage before teardown.
