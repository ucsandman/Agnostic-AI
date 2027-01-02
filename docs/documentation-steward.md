# Documentation Steward

## Daily review

Use a trusted installation of the steward, Node 18+ and Git. For each approved
GitHub repository, read its exact owner/name, default branch and current full
tip from a trusted provider independently of the checkout. Load the last reviewed
SHA from a cursor keyed by owner/name and branch. Never reuse another project's
cursor. Run from the trusted project root with refreshed origin tracking refs.

```sh
node "$STEWARD" audit --repo "$REPO" --branch "$BRANCH" --tip "$TRUSTED_TIP" "$OLD_SHA" "$NEW_SHA"
```

Set `STEWARD` to the trusted absolute path of `engine/docs/steward.cjs` with
[targets-doc.cjs](../engine/docs/targets-doc.cjs) beside it. Add `--agnostic`
for Agnostic AI. Pass only public text with `--description`. The audit runs
offline. It checks a single matching GitHub origin, origin/HEAD when available,
the exact origin branch tip against both NEW_SHA and TRUSTED_TIP, and ancestry
from OLD_SHA. It checks the checkout again before returning. Local refs cannot
prove freshness. Discard the result if the provider identity, default branch or
tip changes on recheck before use or cursor advancement. Stop on missing proof,
a rewritten branch or a missing cursor until a baseline is reviewed.

- Supply `--release SHA` only for a separately verified release commit in the
  new commit's ancestry. An absent release stays unknown. Package and plugin
  versions alone describe source. Never publish draft or flag-off functionality.
- Repeat `--flag PREVIEW` for public top-level boolean defaults in `flags.json`.
  Unknown or missing values stay unknown. Adapt this reader for other formats.
- JSON schema 2 includes repo, branch, pinned refs, change classes, before and after facts,
  optional release facts and findings with evidence, reason, confidence and
  proposed correction. Exit 0 means the audit ran, even with findings. Exit 2
  means invalid inputs or an incomplete audit. Keep the previous review cursor.
- Route high confidence corrections to a scoped docs PR. Only send a `prompt`
  to a reviewer when present. Check the public diff locally and keep human prose.
  Record a no-change decision or the merged fix before advancing the cursor.

The generic profile reads the root npm manifest and README. It checks simple
inline relative links, npm scripts and direct Node paths. It recognizes common
source directories and ignores tests, overlays, private and draft directories
for review routing. These are heuristics. Review the path rules before reuse.
Only allowlisted command names appear. Other runnable script changes set
`unlistedScriptsChanged` without names or bodies, excluding private patterns.
Treat all data as untrusted. Keep reports inside the repository's
access boundary. Only audit approved public surfaces. Extend the profile with
fixtures for other languages, public interfaces and release conventions.

## Agnostic AI

`npm run docs:targets` owns the [target matrix](targets.md) and only the marked
capabilities block in the README. Review the diff after generation.
`npm run docs:check` checks the working tree, including consistency with the registry-backed runtime lookup.
Exit 1 indicates deterministic drift. Narrative warnings stay advisory.
`npm run test:docs` exercises disposable repositories and offline previews.
The [cloud guide](cloud-harness.md) records the canary result. A configured
hook writer, declared interception and observed enforcement are distinct.

## Optional GitHub description

Metadata writes are disabled. To preview public text offline, run
`node engine/docs/description.cjs plan.json`. Supply a local JSON plan with
`repo` (owner/name), `ref` (full SHA), `evidence` (README.md, package.json,
core/templates/targets.json or core/cloud/export.json), and strings `old`
and `next`. The preview only validates the format. It cannot verify remote
state, contact GitHub or apply the change. The CLI rejects `--apply`.
