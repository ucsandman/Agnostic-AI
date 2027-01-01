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

- Claim before you edit. A live claim by another owner is a stop, not something to overwrite.
- Run `check` before the first edit of each file. Out of scope exits 2: ask, do not widen the scope.
- `unknown` is for a tool call that timed out, was cut off or answered ambiguously. A task in `unknown`
  fails `check` and `done` until a note with `--readback` records what the real target shows.
- On cancellation, record where it stopped and leave the work as it is. A cancelled task takes no more writes.
- The ledger is a record, not a lock: it cannot stop a tool call. It is lost with the container, so put
  the same facts in the commit message or the pull request before you finish.
- Never write secrets, private data or transcript text into it.
