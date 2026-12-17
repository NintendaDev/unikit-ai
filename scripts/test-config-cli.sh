#!/bin/bash
# Smoke tests: `unikit-ai config get | list | set | unset` (DEC-011…DEC-024) — GC-1…GC-14, GC-16, GC-21…GC-25, GC-31, GC-33, GC-35.
#
# Every case points UNIKIT_GLOBAL_DIR at a folder of its own under $TMPDIR, so the developer's
# ~/.unikit never changes a result and no case sees another's global file. The project file is the
# real template with its four substitutions filled in (ru, ru, true, development).
#
# Usage: ./scripts/test-config-cli.sh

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
TEMPLATE="$ROOT_DIR/skills/unikit/references/config-template.yaml"

TMPDIR=$(mktemp -d)
trap 'rm -rf "$TMPDIR"' EXIT

echo -e "${BOLD}=== config Smoke Tests ===${NC}"

fail_with() {   # <hint> [file...]
    echo "Assertion failed: $1"
    shift
    for f in "$@"; do echo "--- $f"; tail -20 "$f" 2>/dev/null || true; done
    exit 1
}
expect_eq() { [[ "$1" == "$2" ]] || fail_with "$3 (expected: $2 | got: $1)"; }
# assert_exit <expected> <label> — checks $RC of the last `cli` and stops at the first failure. It
# shadows the counter form of test-fixtures.sh on purpose: the line shape `assert_exit N` is what
# scripts/test-exit-codes.sh counts, and this suite stops at the first broken case.
assert_exit() { [[ "$RC" == "$1" ]] || fail_with "$2 (exit $RC, expected $1)" "$OUT" "$ERR"; }
assert_has() { grep -qF -- "$2" "$1" || fail_with "$3 (no text: $2)" "$1"; }
assert_has_not() { if grep -qF -- "$2" "$1"; then fail_with "$3 (unexpected text: $2)" "$1"; fi; }

OUT="$TMPDIR/out.log"
ERR="$TMPDIR/err.log"
RC=0
cli() {   # <dir> <global dir> <args...>  — stdout → $OUT, stderr → $ERR, sets RC; no terminal
    local dir="$1" global="$2"
    shift 2
    set +e
    (cd "$dir" && UNIKIT_GLOBAL_DIR="$global" node "$CLI" "$@" < /dev/null > "$OUT" 2> "$ERR")
    RC=$?
    set -e
}

global_dir() {   # <name> — a fresh, not yet existing global folder
    normalize_path_for_json "$TMPDIR/global-$1"
}

project_config() {   # <file> — the real template with its substitutions filled in
    mkdir -p "$(dirname "$1")"
    sed -e 's/{{LANGUAGE_UI}}/ru/' -e 's/{{LANGUAGE_ARTIFACTS}}/ru/' \
        -e 's/{{GIT_ENABLED}}/true/' -e 's/{{GIT_BASE_BRANCH}}/development/' "$TEMPLATE" > "$1"
}

new_project() {   # <name> — a folder with .unikit.json and .unikit/config.yaml
    local dir="$TMPDIR/p-$1"
    mkdir -p "$dir"
    printf '%s\n' '{ "version": "3.1.2", "language": "en", "engine": "unity", "agents": [] }' > "$dir/.unikit.json"
    project_config "$dir/.unikit/config.yaml"
    printf '%s' "$dir"
}

write_global() {   # <global dir> <text>
    mkdir -p "$1"
    printf '%s' "$2" > "$1/config.yaml"
}

OUTSIDE="$TMPDIR/outside"
mkdir -p "$OUTSIDE"

# ─────────────────────────────────────────────
# GC-1…GC-4: reading
# ─────────────────────────────────────────────
P1=$(new_project gc1)
G1=$(global_dir gc1)
cli "$P1" "$G1" config get language.ui --json
assert_exit 0 "GC-1: config get in a project"
expect_eq "$(cat "$OUT")" '{"value":"ru","source":"project"}' "GC-1: the project value"
echo "  ✓ GC-1: config get language.ui --json in a project → {\"value\":\"ru\",\"source\":\"project\"}"

G2=$(global_dir gc2)
write_global "$G2" $'language:\n  ui: en\n'
cli "$OUTSIDE" "$G2" config get language.ui --json
assert_exit 0 "GC-2: config get outside a project"
expect_eq "$(cat "$OUT")" '{"value":"en","source":"global"}' "GC-2: the global value"
echo "  ✓ GC-2: outside a project the global value answers with source global"

P3=$(new_project gc3)
sed -i '/^  ui: ru$/d' "$P3/.unikit/config.yaml"
cli "$P3" "$G2" config get language.ui --project --json
expect_eq "$(cat "$OUT")" '{"value":null,"source":"unset"}' "GC-3: --project reads the project file only"
cli "$P3" "$G2" config get language.ui --json
expect_eq "$(cat "$OUT")" '{"value":"en","source":"global"}' "GC-3: without a flag the global value fills the gap"
cli "$P3" "$G2" config get language.ui --global --json
expect_eq "$(cat "$OUT")" '{"value":"en","source":"global"}' "GC-3: --global reads the global file only"
cli "$P3" "$G2" config get language.ui
expect_eq "$(cat "$OUT")" 'en' "GC-3: the text form prints the value alone"
echo "  ✓ GC-3: --project answers unset when only the global file has the key; no flag answers global"

G4=$(global_dir gc4)
write_global "$G4" $'language:\n  artifacts: en\n  extra: x\n'
cli "$P3" "$G4" config get language --json
assert_has "$OUT" '"source":"merged"' "GC-4: a section in both files is merged"
assert_has "$OUT" '"artifacts":"ru"' "GC-4: the project value wins inside the merge"
assert_has "$OUT" '"extra":"x"' "GC-4: a key only the global file has joins the merge"
echo "  ✓ GC-4: a section set in both files answers source merged with the keys of both"

# ─────────────────────────────────────────────
# GC-5 / GC-6: writing
# ─────────────────────────────────────────────
P5=$(new_project gc5)
G5A=$(global_dir gc5a)
G5B=$(global_dir gc5b)
cli "$P5" "$G5B" config set --global git.branch_prefix feat/
assert_exit 0 "GC-5: config set --global"
[[ -f "$G5B/config.yaml" ]] || fail_with "GC-5: the global file is created in UNIKIT_GLOBAL_DIR"
[[ ! -e "$G5A" ]] || fail_with "GC-5: another global folder is untouched"
assert_has "$G5B/config.yaml" '# UniKit global settings, written by `unikit-ai config`.' "GC-5: the header is written"
expect_eq "$(tail -2 "$G5B/config.yaml")" $'git:\n  branch_prefix: feat/' "GC-5: the key is written"
assert_has "$OUT" "Set git.branch_prefix = feat/ in" "GC-5: the confirmation line"
echo "  ✓ GC-5: UNIKIT_GLOBAL_DIR takes the write of config set --global, with the header"

cp "$P5/.unikit/config.yaml" "$TMPDIR/gc6-before.yaml"
cli "$P5" "$G5A" config set --project git.pull_requests.max_level merge
assert_exit 0 "GC-6: config set --project"
CHANGED=$(diff "$TMPDIR/gc6-before.yaml" "$P5/.unikit/config.yaml" | grep -c '^>' || true)
expect_eq "$CHANGED" "1" "GC-6: exactly one line changes"
assert_has "$P5/.unikit/config.yaml" '    max_level: merge   # remind | create | merge' "GC-6: the comment and its spacing stay"
assert_has "$OUT" 'Set git.pull_requests.max_level = merge in .unikit/config.yaml' "GC-6: the confirmation names the project file"
echo "  ✓ GC-6: config set --project changes one line and keeps the comment of the template"

# ─────────────────────────────────────────────
# GC-7 / GC-8: refusals
# ─────────────────────────────────────────────
cli "$P5" "$G5A" config set --project git.nope x
assert_exit 3 "GC-7: an unknown key"
assert_has "$ERR" 'unknown key "git.nope"' "GC-7: the error names the key"
cli "$P5" "$G5A" config set --project git.pull_requests.max_level always
assert_exit 3 "GC-7: a value outside the enum"
assert_has "$ERR" 'expected one of: remind, create, merge' "GC-7: the error lists the values"
cli "$P5" "$G5A" config set --project testing.run.full_run_threshold_percent abc
assert_exit 3 "GC-7: a number expected"
cli "$P5" "$G5A" config set --project --global git.branch_prefix x
assert_exit 3 "GC-7: both flags"
cli "$P5" "$G5A" config set git.branch_prefix x
assert_exit 3 "GC-7: no flag"
assert_has "$ERR" 'choose the file: --project or --global' "GC-7: the error asks for the file"
cli "$P5" "$G5A" config set --project git x
assert_exit 3 "GC-7: a section as a value"
cli "$P5" "$G5A" config get a..b
assert_exit 3 "GC-7: a malformed key"
echo "  ✓ GC-7: unknown key, wrong enum, not a number, both or no flag, a section, a bad key → exit 3"

P8="$TMPDIR/p-gc8"
mkdir -p "$P8"
printf '%s\n' '{ "version": "3.1.2", "language": "en", "engine": "unity", "agents": [] }' > "$P8/.unikit.json"
cli "$P8" "$G5A" config set --project git.branch_prefix x
assert_exit 1 "GC-8: no .unikit/config.yaml"
assert_has "$ERR" '/unikit' "GC-8: the error points to /unikit"
[[ ! -e "$P8/.unikit/config.yaml" ]] || fail_with "GC-8: the project file is not created"
cli "$OUTSIDE" "$G5A" config set --project git.branch_prefix x
assert_exit 1 "GC-8: --project outside a project"
assert_has "$ERR" 'not a UniKit project' "GC-8: the error says so"
echo "  ✓ GC-8: --project without .unikit/config.yaml or outside a project → exit 1, nothing created"

# ─────────────────────────────────────────────
# GC-9: a broken global file
# ─────────────────────────────────────────────
G9=$(global_dir gc9)
write_global "$G9" $'language: [\n'
cli "$P1" "$G9" config get language.ui --json
assert_exit 0 "GC-9: a read with a broken global file"
expect_eq "$(cat "$OUT")" '{"value":"ru","source":"project"}' "GC-9: the project still answers"
assert_has "$ERR" 'is not valid YAML' "GC-9: one WARN line on stderr"
cli "$P1" "$G9" config set --global git.branch_prefix x
assert_exit 5 "GC-9: a write into the broken file"
echo "  ✓ GC-9: a broken global file is ignored with a WARN on reading and refused with exit 5 on writing"

# ─────────────────────────────────────────────
# GC-10: the settings of an installed extension
# ─────────────────────────────────────────────
P10="$TMPDIR/p-gc10"
mkdir -p "$P10"
cat > "$P10/.unikit.json" << 'EOF'
{
  "version": "1.0.0", "language": "en", "engine": "unity", "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [ { "id": "claude", "skillsDir": ".claude/skills", "subagentsDir": ".claude/agents",
                "installedSkills": ["unikit"], "installedSubagents": [] } ],
  "rules": { "installed": { "version": "1.0.0", "core": [], "stack": [] }, "declined": [] }
}
EOF
inject_fake_registry "$P10"
G10=$(global_dir gc10)
cli "$P10" "$G10" update
assert_exit 0 "GC-10: update of the project"
project_config "$P10/.unikit/config.yaml"
EXT10="$TMPDIR/ext-promo"
mkdir -p "$EXT10/skills/promo"
printf -- '---\nname: promo\ndescription: promo skill\n---\n\nPROMO\n' > "$EXT10/skills/promo/SKILL.md"
cat > "$EXT10/extension.json" << 'EOF'
{ "name": "unikit-ext-promo", "version": "1.0.0", "skills": ["skills/promo"],
  "settings": [ { "key": "promo.quality", "type": "enum", "values": ["draft", "final"] },
                { "key": "promo.models_dir", "type": "path", "description": "Where the models live" } ] }
EOF
cli "$P10" "$G10" extension add "$EXT10"
assert_exit 0 "GC-10: extension add"
cli "$P10" "$G10" config set --project extensions.unikit-ext-promo.promo.quality ultra
assert_exit 3 "GC-10: a value outside the declared enum"
cli "$P10" "$G10" config set --project extensions.unikit-ext-promo.promo.nope x
assert_exit 3 "GC-10: a key the extension does not declare"
assert_has "$ERR" 'declares: promo.quality, promo.models_dir' "GC-10: the error lists the declared keys"
cli "$P10" "$G10" config set --project extensions.unikit-ext-promo.promo.quality final
assert_exit 0 "GC-10: a declared value"
expect_eq "$(tail -4 "$P10/.unikit/config.yaml")" $'extensions:\n  unikit-ext-promo:\n    promo:\n      quality: final' "GC-10: the section is written"
cli "$P10" "$G10" config list --json
assert_has "$OUT" '"key": "extensions.unikit-ext-promo.promo.quality"' "GC-10: config list shows the key"
assert_has "$OUT" '"type": "enum"' "GC-10: ...with its type"
echo "  ✓ GC-10: the settings of an installed extension are checked by type and key, listed with their type"

# ─────────────────────────────────────────────
# GC-11: an installed extension with a dot in its name
# ─────────────────────────────────────────────
P11=$(new_project gc11)
node -e '
  const fs = require("fs");
  const file = process.argv[1] + "/.unikit.json";
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  c.extensions = [{ name: "my.ext", source: "./nowhere", version: "1.0.0", replacedSkills: {} }];
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
' "$P11"
G11=$(global_dir gc11)
write_global "$G11" $'extensions:\n  my.ext:\n    k: v\n'
cli "$P11" "$G11" config get extensions.my.ext.k
assert_exit 3 "GC-11: a key of a dotted extension"
assert_has "$ERR" 'rename' "GC-11: the error asks to rename the extension"
cli "$P11" "$G11" config list
assert_exit 0 "GC-11: config list"
assert_has "$OUT" 'extensions.my.ext.k' "GC-11: the section is listed"
echo "  ✓ GC-11: a key of a dotted extension is refused with exit 3; config list still shows it"

# ─────────────────────────────────────────────
# GC-12 / GC-13 / GC-14
# ─────────────────────────────────────────────
P12=$(new_project gc12)
G12=$(global_dir gc12)
BEFORE12=$(wc -l < "$P12/.unikit/config.yaml")
cli "$P12" "$G12" config unset --project testing.run.full_run_threshold_percent
assert_exit 0 "GC-12: config unset"
assert_has "$OUT" 'Removed testing.run.full_run_threshold_percent from .unikit/config.yaml' "GC-12: the confirmation line"
expect_eq "$(wc -l < "$P12/.unikit/config.yaml")" "$((BEFORE12 - 1))" "GC-12: one line removed"
assert_has "$P12/.unikit/config.yaml" 'use_affected_modules: false' "GC-12: the sibling stays"
cli "$P12" "$G12" config unset --project testing.run.full_run_threshold_percent
assert_exit 0 "GC-12: a second unset"
assert_has "$OUT" 'is not set' "GC-12: nothing to remove"
echo "  ✓ GC-12: config unset removes one line; a second run exits 0 with \"is not set\""

cli "$P12" "$G12" config list
for column in KEY PROJECT GLOBAL EFFECTIVE; do assert_has "$OUT" "$column" "GC-13: column $column"; done
cli "$OUTSIDE" "$G12" config list
assert_has "$OUT" 'EFFECTIVE' "GC-13: outside a project"
assert_has_not "$OUT" 'PROJECT' "GC-13: no PROJECT column outside a project"
echo "  ✓ GC-13: config list shows KEY, PROJECT, GLOBAL, EFFECTIVE; outside a project no PROJECT"

G14=$(global_dir gc14)
cli "$OUTSIDE" "$G14" config set --global extensions.some-ext.models_dir D:/models
assert_exit 0 "GC-14: an extension key outside a project"
cli "$OUTSIDE" "$G14" config get extensions.some-ext.models_dir --json
expect_eq "$(cat "$OUT")" '{"value":"D:/models","source":"global"}' "GC-14: the value reads back"
echo "  ✓ GC-14: outside a project an extension key is written to and read from the global file"

# ─────────────────────────────────────────────
# GC-16: config edit needs a terminal
# ─────────────────────────────────────────────
cli "$P1" "$G1" config edit
assert_exit 4 "GC-16: config edit without a terminal"
assert_has "$ERR" 'needs a terminal' "GC-16: the error points to config set / config unset"
assert_has "$ERR" 'config set' "GC-16: ...by name"
echo "  ✓ GC-16: config edit without a terminal exits 4 and points to config set / config unset"

# ─────────────────────────────────────────────
# GC-21…GC-25: write failures, extra arguments, --verbose with --json, unset of a section, values with '-'
# ─────────────────────────────────────────────
G21FILE="$TMPDIR/global-as-a-file"
printf 'not a folder\n' > "$G21FILE"
cli "$P1" "$(normalize_path_for_json "$G21FILE")" config set --global git.branch_prefix x
assert_exit 5 "GC-21: a global folder that is a file"
assert_has "$ERR" 'could not write' "GC-21: the error says the file could not be written"
assert_has_not "$ERR" '    at ' "GC-21: no stack trace"
echo "  ✓ GC-21: a write that cannot happen exits 5 with a message, no stack trace"

P22=$(new_project gc22)
cp "$P22/.unikit/config.yaml" "$TMPDIR/gc22-before.yaml"
cli "$P22" "$G1" config set --project git.base_branch my branch
assert_exit 3 "GC-22: an extra argument"
cmp -s "$TMPDIR/gc22-before.yaml" "$P22/.unikit/config.yaml" || fail_with "GC-22: the file is unchanged"
echo "  ✓ GC-22: an extra argument is refused with exit 3 and nothing is written"

cli "$P1" "$G1" --verbose config get language.ui --json
assert_exit 0 "GC-23: --verbose config get --json"
expect_eq "$(cat "$OUT")" '{"value":"ru","source":"project"}' "GC-23: stdout holds the JSON line alone"
echo "  ✓ GC-23: with --verbose the INFO lines stay off stdout; the JSON line is alone"

cli "$P22" "$G1" config unset --project git
assert_exit 3 "GC-24: unset of a section"
assert_has "$ERR" 'is a section' "GC-24: the error names the section"
cmp -s "$TMPDIR/gc22-before.yaml" "$P22/.unikit/config.yaml" || fail_with "GC-24: the file is unchanged"
echo "  ✓ GC-24: config unset of a section is refused with exit 3, like set"

cli "$P22" "$G1" config set --project workflow.research_relevance_days -5
assert_exit 3 "GC-25: a value starting with - without --"
cli "$P22" "$G1" config set --project workflow.research_relevance_days -- -5
assert_exit 0 "GC-25: a value starting with - after --"
assert_has "$P22/.unikit/config.yaml" 'research_relevance_days: -5' "GC-25: the value is written"
echo "  ✓ GC-25: a value starting with - goes after --; without it the command exits 3"

# ─────────────────────────────────────────────
# GC-31: a global file that is a symbolic link is written through — the target changes, the link stays
# ─────────────────────────────────────────────
G31=$(global_dir gc31)
REAL31="$TMPDIR/real-gc31"
mkdir -p "$G31" "$REAL31"
printf 'git:\n  branch_prefix: a/\n' > "$REAL31/config.yaml"
if MSYS=winsymlinks:nativestrict ln -s "$REAL31/config.yaml" "$G31/config.yaml" 2> /dev/null && [[ -L "$G31/config.yaml" ]]; then
    cli "$OUTSIDE" "$G31" config set --global git.branch_prefix b/
    assert_exit 0 "GC-31: config set --global through a link"
    [[ -L "$G31/config.yaml" ]] || fail_with "GC-31: the link stays a link"
    assert_has "$REAL31/config.yaml" 'branch_prefix: b/' "GC-31: the target of the link holds the new value"
    echo "  ✓ GC-31: a global file that is a symbolic link is written through, the link stays"
else
    echo "  ✓ GC-31: SKIP (symbolic links cannot be created here)"
fi

# ─────────────────────────────────────────────
# GC-33: a settings file that exists but cannot be read is never taken for a missing one — a write that
# did would replace it with the header and one key. A folder at the file path fails the read on every
# platform; on POSIX (not as root) a file without read permission is the real-world case.
# ─────────────────────────────────────────────
G33=$(global_dir gc33)
mkdir -p "$G33/config.yaml"
cli "$OUTSIDE" "$G33" config get language.ui --json
assert_exit 0 "GC-33: a read over an unreadable global file"
expect_eq "$(cat "$OUT")" '{"value":null,"source":"unset"}' "GC-33: the unreadable file contributes nothing"
assert_has "$ERR" 'cannot be read' "GC-33: one WARN says the file cannot be read"
cli "$OUTSIDE" "$G33" config set --global git.branch_prefix x
assert_exit 5 "GC-33: set refuses an unreadable global file"
assert_has "$ERR" 'cannot be read' "GC-33: the refusal says the file cannot be read"
assert_has_not "$ERR" '    at ' "GC-33: no stack trace"
cli "$OUTSIDE" "$G33" config unset --global git.branch_prefix
assert_exit 5 "GC-33: unset refuses an unreadable global file instead of saying the key is not set"
[[ -d "$G33/config.yaml" ]] || fail_with "GC-33: the folder at the file path is untouched"
case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) G33_POSIX=0 ;;
    *) G33_POSIX=1 ;;
esac
if [[ "$G33_POSIX" == 1 && "$(id -u)" != 0 ]]; then
    G33B=$(global_dir gc33b)
    mkdir -p "$G33B"
    printf 'git:\n  branch_prefix: keep/\n' > "$G33B/config.yaml"
    chmod 000 "$G33B/config.yaml"
    cli "$OUTSIDE" "$G33B" config set --global git.branch_prefix x
    chmod 600 "$G33B/config.yaml"
    assert_exit 5 "GC-33: set refuses a global file without read permission"
    assert_has "$G33B/config.yaml" 'branch_prefix: keep/' "GC-33: the file without read permission keeps its content"
    echo "  ✓ GC-33: an unreadable settings file is warned about on read and refused on write (folder and permission cases)"
else
    echo "  ✓ GC-33: an unreadable settings file is warned about on read and refused on write (folder case; permission case: SKIP — no POSIX permissions here or running as root)"
fi

# GC-35: config list over an unreadable global file — exit 0, one WARN line, the table still printed
cli "$OUTSIDE" "$G33" config list
assert_exit 0 "GC-35: config list over an unreadable global file"
expect_eq "$({ grep -c 'cannot be read' "$ERR" || true; })" "1" "GC-35: exactly one WARN line"
assert_has "$OUT" 'language.ui' "GC-35: the keys are still listed"
echo "  ✓ GC-35: config list over an unreadable global file warns once and lists the keys"

echo ""
echo "config smoke tests passed"
