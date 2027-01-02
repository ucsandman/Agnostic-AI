# Cloud harness

A fresh Claude Code cloud session has none of the harness: `~/.claude` stays on your machine. This page
covers the portable subset in `plugins/agnostic-harness`, how to deliver it, and what it cannot do.

The [export manifest](../core/cloud/export.json) identifies the source bundle as `0.2.0`.
The live hook canary ran unblocked (see the verification table below).

**It adds instructions, roles and checks. It adds no enforcement.** It ships no hooks, permission rules,
MCP servers or credentials.

## Set it up

There are two separate decisions.

### A. Deliver the source (recommended, no install)

1. In a checkout, on the commit you want to pin and have pushed, print the setup script:
   `node engine/cloud/build.cjs --bootstrap`
2. In claude.ai/code, edit your own environment (not an organization-shared one) and paste it in **Setup script**.
3. Start a new session with this prompt:

   ```text
   Read /opt/agnostic-harness/skills/cloud-boot/SKILL.md in full and follow it before anything else.
   If that file is missing, tell me and stay read-only. The lock digest to pass to its preflight is
   <LOCK_SHA256 from the setup script>. Then tell me the preflight result,
   which instruction files you read, and what is unproven. My task: <task>
   ```

The script downloads the pinned commit from `raw.githubusercontent.com`, checks each file, and adds a marked
section to the container's `~/.claude/CLAUDE.md` that points at the boot skill. It always exits 0, because a
failing setup script stops the session. On any mismatch it delivers nothing and the section says read-only.

**If a download fails**, new sessions can reuse that result for about two days, because the platform caches a
finished setup. Change `ATTEMPT` in the setup script to force a fresh run.

### B. Load it as a plugin (your approval needed)

This adds the skills and the five named roles to the session. Pick one:

- Set `LOAD_AS_PLUGIN=1` in the setup script. It affects that environment only.
- Add it to your claude.ai account at **Customize > Plugins**, by upload or from this repository's
  marketplace once merged. It then loads in all your sessions, including Projects threads.
- On your own machine: `claude plugin marketplace add ucsandman/Agnostic-AI`, then
  `claude plugin install agnostic-harness@agnostic-ai`. The full local harness does not need it.

The digest still has to come from you: put the prompt's digest line in, or preflight stays `READ_ONLY`.
`npm run cloud:check` prints it. Claude Code updates a plugin on its own schedule, so an old digest gives `STOP`.

Without B, the boot skill tells Claude to read a role's file and pass it to a general agent with the same model.

**Codex:** point it at `plugins/agnostic-harness/AGENTS.md`. Role files for it are in `codex/agents/`.

## What loads by itself

| Item | Blank | One repository | Several repositories | Projects thread |
|---|---|---|---|---|
| Local `~/.claude` rules, hooks, memory, permissions | no | no | no | no |
| Container `~/.claude/CLAUDE.md` written by the setup script | yes | yes | yes | not tested |
| A repository's `CLAUDE.md` | none | yes | yes | yes |
| A repository's hooks, `deny` and `ask` rules | none | yes | **no** | **no** |
| A repository's `allow` rules and marketplaces | none | no | no | no |
| A repository's `.mcp.json` | none | yes | no | no |
| claude.ai plugins, skills and connectors | yes | yes | yes | yes |

From Anthropic's documentation, read 2027-01-01:
[cloud environments](https://code.claude.com/docs/en/cloud-environments),
[settings in cloud sessions](https://code.claude.com/docs/en/settings#settings-in-cloud-sessions),
[Projects](https://code.claude.com/docs/en/claude-projects). The boot skill assumes none of it and reads every file itself.

## Capability matrix

Where a capability lives: **L** local only, **P** portable in the export, **A** claude.ai account,
**E** cloud environment, **X** not available. Evidence is from one cloud session on 2027-01-01, Claude Code 2.1.358.

| Capability | Canonical source | Where | Result | Evidence, or what would settle it |
|---|---|---|---|---|
| Working rules | `core/rules/global-rules.md` | P (excerpt) | pass | `reg-cloud` 1, 2 |
| Boot contract | `core/cloud/boot.md` | P | pass | `reg-cloud` 8 |
| Version lock | `engine/cloud/runtime/lock.cjs` | P | pass | `reg-cloud` 1. No digest from you means read-only |
| Named roles and models | `agents/*.md`, `core/cloud/export.json` | P | pass | `claude plugin validate --strict`; all five roles loaded as a plugin, and a `haiku-scout` worker ran on haiku. Other roles were not run |
| Codex roles | `core/port.json` ladder, `engine/harness/targets/codex.cjs` | P | unverified | Rendered and tested as text. Needs a Codex run |
| `advisor` role | `agents/advisor.md` | L | excluded | Its model is set by a local hook |
| Task contract | `tools/task-contract` | P | pass | Its own 20 tests; files copied unchanged |
| Checkpoint ledger | `engine/cloud/runtime/ledger.cjs` | P | pass | `reg-cloud` 7. Cooperative: it cannot stop a tool |
| Local guard policy, called by hand | `core/safety/guards.json`, `engine/hooks/dashclaw-guard.cjs` | P | pass | `reg-cloud` 5. Known-bad patterns only |
| The same guard as a live hook | `engine/hooks/*` | L | **fail** | The canary ran unblocked in this session |
| Permission rules | `settings.json` | L | absent | No settings file in the session |
| DashClaw approvals | DashClaw MCP connector | A | partial | Connector answered one read-only call. Guard and approval flow not exercised |
| Resource governors (budget, model, batch guards) | `engine/hooks/*-guard.cjs` | L | absent | Replaced by stated limits: 3 workers at once, 8 in total |
| Nested delegation | module `delegation-and-model-routing` | X | absent | Session spawn depth is 1; roles have no Agent tool |
| Workflows | `workflows/*.js` | L | excluded | Allow more agents than the export's limit |
| Mods, context engine, memory, scheduled jobs | `engine/mods`, `engine/context`, overlay, `jobs/` | L | absent | Need local hooks, files or a scheduler |
| Skills library | its own repository | A | not exported | Not in this repository |
| Setup script | `core/cloud/bootstrap.sh` | E | pass outside the platform | Downloaded and verified from GitHub. As an environment's setup script: unverified, needs one new session |
| A fresh session follows it unprompted | `core/cloud/boot.md` | E | pass, one run each | Headless sessions in clean folders: two repositories (ran the boot, then edited), blank (refused a force push), failed download (stayed read-only) |
| A claude.ai session with several repositories, a Projects thread | none | E | unverified | Needs one real session of each |

## When a protection is required

Ask for it by name: `preflight.cjs --require hooks`. Hooks, permissions and DashClaw are never reported as
working by a script, so the session becomes read-only and says what is missing. For work that must have
enforced hooks, use a session with one repository that commits them, or a session on your own machine.

## Change it

Edit the canonical source or `core/cloud/export.json`, then run `npm run cloud:build` and
`node engine/tests/reg-cloud.cjs`. The build fails when source text an edit relies on has moved, when a rule
appears twice, or when the guard would be left out. Raise `version` in `export.json` with each release, and
re-pin the setup script afterwards. An edit to a guard, role or rule named in the export needs a rebuild too.

## Roll back

Nothing local changes: `npm run setup`, `sync` and `port` do not read `plugins/`.

1. **Environment:** clear the setup script, or pin an earlier commit. New sessions follow; running ones keep their copy.
2. **Account plugin:** remove it at **Customize > Plugins**.
3. **Repository:** revert the commits. They only add files, apart from one line or entry in each shared index.

## Adopting bounded tasks

Read the [task checkpoint recipe](../core/cloud/task-checkpoint.md#optional-bounded-offline-work).
Claude Code can follow the exported task-checkpoint skill. Codex can follow the same file from
the plugin's AGENTS.md. For MoltFire, explicitly provide the recipe and a trusted Node 18+
checkout and call `node engine/cloud/runtime/ledger.cjs` in place of the plugin command.
No adapter activation, hook loading or live client behavior is assumed. Leave existing claims
unchanged. Opt in on the next new task, keeping all existing approval and verification gates.
Never reset an unfinished budget by claiming another ID.

The Practical Systems offline company loop maps its trigger to the task ID, frozen request to
the claim, cycle history to notes, builder run to the chained attempt and candidate digest,
and review to the bound evidence and verdict. Use `node engine/tests/reg-cloud.cjs` section 7
for the synthetic repair and resume example. Its reviewer is a function in the test process.
A real independent review requires a separate trusted actor to check the exact bytes, original
inputs and exit results. A local writer can rewrite history and recalculate hashes. Retain the
last trusted checkpoint externally to detect rollback. The ledger serializes receipt writes
only. Run a single owner and reconcile interrupted work before resuming.
