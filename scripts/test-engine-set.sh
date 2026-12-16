#!/bin/bash
# Smoke tests: `unikit-ai engine set <id> [--bridges <ids>|none]` (DEC-007, DEC-021) — ENS-1…ENS-11.
#
# Scope:
#   - argument and project errors: unknown engine (3), outside a project (1), the same engine (0),
#     no terminal and no --bridges while the new engine has bridges (3), an unknown bridge (3)
#   - a full unity → godot switch: the previous bridges leave the selection and the settings files,
#     the skills, an extension skill and the bridge notes follow the new engine
#   - code rules (RISK-004): a rule with the same id and version is fetched again for the new engine,
#     a rule the new engine lacks goes with its reference, a locally edited rule stays with a WARN
#   - a settings entry somebody else wrote under the code of a command-line bridge survives
#
# The project is seeded with `use_fake_registry … schema2-valid`; `init`/`update` install no code
# rules (that is /unikit Step 9), so the rules are installed explicitly with `rules install <ids>`.
# The official level is the offline fixture (`test-fixtures.sh`), so nothing goes to the network.
#
# Usage: ./scripts/test-engine-set.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [ ! -f "$ROOT_DIR/rules-registry/manifest.json" ]; then
    bash "$SCRIPT_DIR/download-rules.sh"
fi

# shellcheck source=./test-fixtures.sh
source "$SCRIPT_DIR/test-fixtures.sh"

ensure_build

CLI="$ROOT_DIR/dist/cli/index.js"

TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT

echo -e "${BOLD}=== engine set Smoke Tests ===${NC}"

run_cli() {   # <project> <args...>  — stdin is /dev/null: no terminal
    local project="$1"
    shift
    (cd "$project" && node "$CLI" "$@" < /dev/null)
}

copy_state() {   # <project> <name>  — prints the path of a copy of a project in its current state
    local dir="$TMPDIR/p-$2"
    cp -R "$1" "$dir"
    printf '%s' "$dir"
}

json_get() {   # <file> <js expression over c>
    node -e "const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); const v = ($2); console.log(typeof v === 'string' ? v : JSON.stringify(v));" "$1"
}

# ─────────────────────────────────────────────
# Base project: unity, claude with unikit-plan, Biome MCP + Unity CLI selected, two code rules,
# an extension skill with engine files, a bridge note for Biome.
# ─────────────────────────────────────────────
P="$TMPDIR/base"
mkdir -p "$P"
use_fake_registry "$P" unity schema2-valid \
    '[{"id":"claude","skillsDir":".claude/skills","subagentsDir":".claude/agents","installedSkills":["unikit-plan"],"installedSubagents":[]}]'
node -e "const fs = require('fs'); const f = process.argv[1]; const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.engineBridges.selected = { 'unity-biome-mcp': 'unity-biome-mcp', 'unity-cli': 'unity' }; fs.writeFileSync(f, JSON.stringify(c, null, 2));" "$P/.unikit.json"

assert_cmd_exit 0 "setup: update" "$TMPDIR/setup-update.log" -- run_cli "$P" update
assert_cmd_exit 0 "setup: rules install code-style sample-stack-rule" "$TMPDIR/setup-rules.log" -- \
    run_cli "$P" rules install code-style sample-stack-rule

EXT="$TMPDIR/unikit-ext-promo"
mkdir -p "$EXT/skills/promo/engines/unity/references" "$EXT/skills/promo/engines/godot/references" "$EXT/skills/promo/engines/unity/templates"
printf '{ "name": "unikit-ext-promo", "version": "1.0.0", "skills": ["skills/promo"] }\n' > "$EXT/extension.json"
printf -- '---\nname: promo\ndescription: Promo capture skill for engine set tests\n---\n\n# Promo\n' > "$EXT/skills/promo/SKILL.md"
printf 'Unity capture.\n' > "$EXT/skills/promo/engines/unity/references/capture.md"
printf 'Godot capture.\n' > "$EXT/skills/promo/engines/godot/references/capture.md"
printf 'class Rec {}\n' > "$EXT/skills/promo/engines/unity/templates/Rec.cs"
assert_cmd_exit 0 "setup: extension add" "$TMPDIR/setup-ext.log" -- run_cli "$P" extension add "$EXT"

mkdir -p "$P/.unikit/bridge-notes"
printf -- '---\nbridge: unity-biome-mcp\n---\n\n# Notes\n' > "$P/.unikit/bridge-notes/unity-biome-mcp.md"

CORE="$P/.unikit/memory/code/core"
STACK="$P/.unikit/memory/code/stack"
if grep -qF 'schema2-valid unity fixture' "$CORE/code-style.md" \
    && [[ -f "$STACK/sample-stack-rule.md" && -f "$STACK/references/sample-stack-rule-quickref.md" ]] \
    && grep -qF '"unity-biome-mcp"' "$P/.mcp.json" \
    && grep -qF 'unity-biome-mcp' "$P/.unikit/system/engine-bridges/BRIDGES.md" \
    && [[ -f "$P/.claude/skills/promo/templates/Rec.cs" ]]; then
    pass "setup: unity rules, Biome entry, BRIDGES.md and the extension skill are in place"
else
    fail "setup: the base project is not in the expected state"
    cat "$TMPDIR/setup-update.log" "$TMPDIR/setup-rules.log" "$TMPDIR/setup-ext.log" 2>/dev/null | tail -40
fi

P7=$(copy_state "$P" ens7)
P8=$(copy_state "$P" ens8)
P10=$(copy_state "$P" ens10)
P11=$(copy_state "$P" ens11)

# ENS-1 — unknown engine
SHA1=$(sha_of "$P/.unikit.json")
assert_cmd_exit 3 "ENS-1 unknown engine bevy" "$TMPDIR/ens1.log" -- run_cli "$P" engine set bevy
assert_file_unchanged "$P/.unikit.json" "$SHA1" "ENS-1 .unikit.json unchanged"
assert_stdout_contains "$TMPDIR/ens1.log" 'Unknown engine "bevy"' "ENS-1 the error names the engine"

# ENS-2 — outside a project
NOPROJ="$TMPDIR/no-project"
mkdir -p "$NOPROJ"
assert_cmd_exit 1 "ENS-2 outside a project" "$TMPDIR/ens2.log" -- run_cli "$NOPROJ" engine set godot --bridges none

# ENS-3 — the same engine
assert_cmd_exit 0 "ENS-3 the same engine" "$TMPDIR/ens3.log" -- run_cli "$P" engine set unity
assert_stdout_contains "$TMPDIR/ens3.log" 'Engine is already unity.' "ENS-3 message"
assert_file_unchanged "$P/.unikit.json" "$SHA1" "ENS-3 .unikit.json unchanged"

# ENS-4 — no terminal and no --bridges while the new engine has bridges
assert_cmd_exit 3 "ENS-4 no terminal, no --bridges" "$TMPDIR/ens4.log" -- run_cli "$P" engine set godot
assert_stdout_contains "$TMPDIR/ens4.log" '--bridges' "ENS-4 the hint names --bridges"
assert_file_unchanged "$P/.unikit.json" "$SHA1" "ENS-4 .unikit.json unchanged"

# ENS-5 — the full switch unity → godot --bridges none
assert_cmd_exit 0 "ENS-5 engine set godot --bridges none" "$TMPDIR/ens5.log" -- run_cli "$P" engine set godot --bridges none
assert_stdout_contains "$TMPDIR/ens5.log" 'Engine: unity → godot.' "ENS-5 summary line"
[[ "$(json_get "$P/.unikit.json" 'c.engine')" == "godot" ]] && pass "ENS-5 engine is godot" || fail "ENS-5 engine is godot"
[[ "$(json_get "$P/.unikit.json" 'c.engineBridges.selected')" == "{}" ]] && pass "ENS-5 no bridge selected" || fail "ENS-5 no bridge selected"
if grep -qF '"unity-biome-mcp"' "$P/.mcp.json"; then fail "ENS-5 the Biome entry left .mcp.json"; else pass "ENS-5 the Biome entry left .mcp.json"; fi
assert_stdout_contains "$P/.claude/skills/unikit-plan/references/ENGINE_RULES.md" 'Engine Rules: Godot' "ENS-5 unikit-plan ENGINE_RULES.md is the Godot one"
# Without a selected bridge the installer writes no BRIDGES.md and deletes the previous one as an
# orphan; a grep over the missing file would pass whatever it held, so the check is on the file itself.
[[ ! -e "$P/.unikit/system/engine-bridges/BRIDGES.md" ]] \
    && pass "ENS-5 the unity BRIDGES.md is gone (no bridge selected)" \
    || fail "ENS-5 the unity BRIDGES.md is gone (no bridge selected)"
if [[ ! -f "$P/.unikit/bridge-notes/unity-biome-mcp.md" && -f "$P/.unikit/bridge-notes/archive/unity-biome-mcp.md" ]]; then
    pass "ENS-5 the Biome notes moved to the archive"
else
    fail "ENS-5 the Biome notes moved to the archive"
fi

# ENS-6 — RISK-004: the same id and version are fetched again; a rule godot lacks goes
assert_stdout_contains "$CORE/code-style.md" 'schema2-valid godot fixture' "ENS-6 code-style is the godot text"
[[ ! -f "$STACK/sample-stack-rule.md" ]] && pass "ENS-6 sample-stack-rule removed" || fail "ENS-6 sample-stack-rule removed"
[[ ! -f "$STACK/references/sample-stack-rule-quickref.md" ]] && pass "ENS-6 its reference removed" || fail "ENS-6 its reference removed"
if grep -qF 'sample-stack-rule' "$P/.unikit.json"; then fail "ENS-6 rules.installed without sample-stack-rule"; else pass "ENS-6 rules.installed without sample-stack-rule"; fi

# ENS-9 — the extension skill follows the engine
[[ ! -f "$P/.claude/skills/promo/templates/Rec.cs" ]] && pass "ENS-9 the unity template of the extension skill is gone" || fail "ENS-9 the unity template of the extension skill is gone"
assert_stdout_contains "$P/.claude/skills/promo/references/capture.md" 'Godot capture.' "ENS-9 capture.md is the godot text"

# ENS-7 — a locally edited rule stays, with a WARN
printf '\nLOCAL EDIT\n' >> "$P7/.unikit/memory/code/core/code-style.md"
SHA7=$(sha_of "$P7/.unikit/memory/code/core/code-style.md")
assert_cmd_exit 0 "ENS-7 engine set with an edited rule" "$TMPDIR/ens7.log" -- run_cli "$P7" engine set godot --bridges none
assert_file_unchanged "$P7/.unikit/memory/code/core/code-style.md" "$SHA7" "ENS-7 the edited rule is untouched"
assert_stdout_contains "$TMPDIR/ens7.log" '[WARN][engine-switch-rules] rule "code-style" has local changes' "ENS-7 WARN line"

# ENS-8 — an entry somebody else wrote under the code of the command-line bridge survives
node -e "const fs = require('fs'); const f = process.argv[1]; const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.mcpServers = c.mcpServers || {}; c.mcpServers.unity = { command: 'my-own-unity-server' }; fs.writeFileSync(f, JSON.stringify(c, null, 2));" "$P8/.mcp.json"
assert_cmd_exit 0 "ENS-8 engine set with a foreign unity entry" "$TMPDIR/ens8.log" -- run_cli "$P8" engine set godot --bridges none
assert_stdout_contains "$P8/.mcp.json" 'my-own-unity-server' "ENS-8 the foreign unity entry survives"

# ENS-10 — --bridges with an id of the new catalog; an unknown id is exit 3
SHA10=$(sha_of "$P10/.unikit.json")
assert_cmd_exit 3 "ENS-10 unknown bridge" "$TMPDIR/ens10a.log" -- run_cli "$P10" engine set godot --bridges nope
assert_file_unchanged "$P10/.unikit.json" "$SHA10" "ENS-10 .unikit.json unchanged after an unknown bridge"
assert_cmd_exit 0 "ENS-10 --bridges fennara-godot-mcp" "$TMPDIR/ens10b.log" -- run_cli "$P10" engine set godot --bridges fennara-godot-mcp
[[ "$(json_get "$P10/.unikit.json" 'c.engineBridges.selected')" == '{"fennara-godot-mcp":"fennara"}' ]] \
    && pass "ENS-10 fennara selected" || fail "ENS-10 fennara selected: $(json_get "$P10/.unikit.json" 'c.engineBridges.selected')"
assert_stdout_contains "$P10/.mcp.json" '"fennara"' "ENS-10 the fennara entry is in .mcp.json"
if grep -qF '"unity-biome-mcp"' "$P10/.mcp.json"; then fail "ENS-10 the Biome entry left .mcp.json"; else pass "ENS-10 the Biome entry left .mcp.json"; fi
# A bridge is selected, so BRIDGES.md exists: it names the new bridge and no bridge of the old engine.
B10="$P10/.unikit/system/engine-bridges/BRIDGES.md"
if [[ -f "$B10" ]] && grep -qF 'fennara-godot-mcp' "$B10" && ! grep -qE 'unity-biome-mcp|unity-cli' "$B10"; then
    pass "ENS-10 BRIDGES.md names fennara and no unity bridge"
else
    fail "ENS-10 BRIDGES.md names fennara and no unity bridge"
fi

# ENS-11 — a rule the user deleted stays deleted: the switch does not fetch it, the update pass drops its entry
grep -qF '"name": "code-style"' "$P11/.unikit.json" \
    && pass "ENS-11 precondition: the entry is in .unikit.json" || fail "ENS-11 precondition: the entry is in .unikit.json"
rm "$P11/.unikit/memory/code/core/code-style.md"
assert_cmd_exit 0 "ENS-11 engine set with a deleted rule" "$TMPDIR/ens11.log" -- run_cli "$P11" engine set godot --bridges none
[[ ! -e "$P11/.unikit/memory/code/core/code-style.md" ]] && pass "ENS-11 the deleted rule does not come back" || fail "ENS-11 the deleted rule does not come back"
if grep -qF '"name": "code-style"' "$P11/.unikit.json"; then fail "ENS-11 its entry left .unikit.json"; else pass "ENS-11 its entry left .unikit.json"; fi

print_summary_and_exit "engine set Smoke Tests"
