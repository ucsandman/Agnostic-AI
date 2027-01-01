# Guarded write

One consequential write, one decision. This skill uses DashClaw's own guard and approval flow. It holds
no credentials and cannot approve anything by itself.

`$H` is the plugin root (`${CLAUDE_PLUGIN_ROOT}`, or `../..` from this skill's folder).

1. **Write down the act**: exact command or request, target, environment, side effects, rollback.
2. **Check local policy.** This runs the harness's existing guard offline:

   ```sh
   node "$H/scripts/guard-check.cjs" --command - <<'END_OF_ACT'
   THE EXACT COMMAND
   END_OF_ACT
   ```

   Keep the quotes around the first `END_OF_ACT` and start the last one at column 1, so the shell changes nothing.

   Exit 2 is a denial and it is final here. Exit 0 prints `NO_OBJECTION`, which is not permission: the
   policy is a list of known-bad patterns and misses variants.
3. **Ask DashClaw.** Call the connected `dashclaw_guard` tool with the real act. If no such tool is
   connected, or it fails to authenticate, stop. Hand the operator the act from step 1.
4. **Classify the reply** with the raw JSON, unedited:

   ```sh
   node "$H/scripts/guard-check.cjs" --verdict - <<'END_OF_REPLY'
   THE RAW JSON
   END_OF_REPLY
   ```

   | Output | Exit | Do |
   |---|---|---|
   | `PROCEED` | 0 | Run the act once, exactly as submitted |
   | `WAIT` | 3 | Call `dashclaw_wait_for_approval` with the returned `action_id`, then classify that reply with `--approval -` |
   | `BLOCKED` | 2 | Do not act. This includes errors, timeouts, empty or unfamiliar replies |

   The output repeats the reply's `action_id`. If it is not the one for this act, treat it as `BLOCKED`.
   When the reply says `require_approval` without `"recorded": true`, first call `dashclaw_record` with
   status `pending_approval` and the same act, and wait on the `action_id` it returns.
5. **Act once, then read the target back.** Close the record with `dashclaw_record`. If the outcome is
   ambiguous, mark the task `unknown`, inspect the target, and do not retry blind.

An approval covers one run of one act. A changed command, target or environment starts again at step 1.
The operator's confirmation in chat is needed as well for the hard stops in the working agreement.
A reply you typed, a sample, or a test fixture is never an approval.
