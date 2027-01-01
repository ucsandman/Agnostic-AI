#!/bin/bash
# Cloud setup script for the Agnostic harness export. Paste it into your own environment's
# "Setup script" box. It downloads one pinned version, checks every byte, and tells each new
# session where to read it. It holds no secret, installs no plugin, hook or permission, and
# always exits 0: if anything does not match, the session starts with a read-only notice instead.
COMMIT="__COMMIT__"
LOCK_SHA256="__LOCK_SHA256__"
# 1 also lets Claude Code load the verified copy as a plugin (skills and roles, no hooks).
LOAD_AS_PLUGIN=0
# The platform reuses a finished setup for about two days. After a failed download, change this number to retry.
ATTEMPT=1

DEST="${AGNOSTIC_DEST:-/opt/agnostic-harness}"
BASE="${AGNOSTIC_BASE:-https://raw.githubusercontent.com/ucsandman/Agnostic-AI/$COMMIT/plugins/agnostic-harness}"
CLAUDE_HOME="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
PLUGIN_COPY="$CLAUDE_HOME/skills/agnostic-harness"
MEMORY="$CLAUDE_HOME/CLAUDE.md"
TMP="$(mktemp -d)" || TMP=""

get() { mkdir -p "$TMP/h/$(dirname "$1")" && curl -fsSL --retry 2 --max-time 30 -o "$TMP/h/$1" "$BASE/$1"; }

fetch_and_verify() {
  [ -n "$TMP" ] && get harness.lock.json || return 1
  echo "$LOCK_SHA256  $TMP/h/harness.lock.json" | sha256sum -c --status || return 1
  # The lock is trusted from here on, so its file list and hashes are too.
  node -e 'for (const [f, h] of Object.entries(require(process.argv[1]).files)) console.log(h + "  " + f)' \
    "$TMP/h/harness.lock.json" > "$TMP/sums" && [ -s "$TMP/sums" ] || return 1
  while read -r _ file; do get "$file" || return 1; done < "$TMP/sums"
  (cd "$TMP/h" && sha256sum -c --status "$TMP/sums")
}

deliver() {
  fetch_and_verify && mkdir -p "$(dirname "$DEST")" && mv -T "$TMP/h" "$DEST" && [ -f "$DEST/skills/cloud-boot/SKILL.md" ] || return 1
  [ "$LOAD_AS_PLUGIN" != 1 ] || { mkdir -p "$CLAUDE_HOME/skills" && cp -r "$DEST" "$PLUGIN_COPY"; }
}

# The harness section of the user CLAUDE.md. Complete old sections go; everything else in the file is kept,
# and an opening marker without its end is left alone.
notice() {
  local old new
  mkdir -p "$CLAUDE_HOME" && touch "$MEMORY" || return 1
  old="$(cat "$MEMORY"; echo x)" || return 1
  new="$(printf '%s' "${old%x}" | awk '
    { line = $0; sub(/\r$/, "", line) }
    line == "<!-- agnostic-cloud:start -->" { printf "%s", held; held = $0 "\n"; open = 1; next }
    open && line == "<!-- agnostic-cloud:end -->" { held = ""; open = 0; next }
    open { held = held $0 "\n"; next }
    { print }
    END { printf "%s", held }')" || return 1
  { [ -z "$new" ] || printf '%s\n' "$new"; echo '<!-- agnostic-cloud:start -->'; cat; echo '<!-- agnostic-cloud:end -->'; } > "$MEMORY"
}

rm -rf "$DEST" "$PLUGIN_COPY"
if deliver && notice <<EOF
# Agnostic harness: source delivered, protections not proven
Before any other work, read $DEST/skills/cloud-boot/SKILL.md in full and follow it. Run its preflight with
\`--expect $LOCK_SHA256\`. Hooks and permissions are unknown until tested. Make no consequential write without
its guarded-write skill.
EOF
then
  echo "agnostic harness: verified $COMMIT"
else
  rm -rf "$DEST" "$PLUGIN_COPY"
  notice <<'EOF' || echo "agnostic harness: the notice could not be written either"
# Agnostic harness: NOT AVAILABLE
The pinned harness could not be downloaded or did not match its checksum. Tell the operator first. Until they
answer, this session is read-only research: no edits, no push, no merge, no deploy, no message, no settings or
external write. Do not fetch another version and do not recreate the rules from memory. New sessions may reuse
this result for about two days: the operator can retry now by changing ATTEMPT in the environment's setup script.
EOF
  echo "agnostic harness: not delivered"
fi
[ -z "$TMP" ] || rm -rf "$TMP"
exit 0
