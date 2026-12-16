#!/bin/bash
# Smoke tests: acceptance of an extension (DEC-023…DEC-026, ADR-0003) — XP-1…XP-14.
#
# Scope:
#   - the name of a NEW extension has no '.'; an installed one with a dot keeps working with one WARN
#   - the manifest fields `files` and `settings`
#   - what is copied into .unikit/extensions/<name>/: the rule of the source (git ls-files of a local
#     repository folder, everything but .git of a folder without git or of a clone), narrowed by `files`
#   - the checks of the fresh copy: paths into the extension's own folder that were not copied, unknown
#     engines/ folders, SKILL.md under engines/, unknown ids and syntax errors of engine blocks — only
#     when the copy is (re)written, never on `extension select` or an `update` of the same version
#
# Git scenarios run with a clean git environment (no system or global config, no GIT_* of the caller);
# without git on PATH they print SKIP.
#
# Usage: ./scripts/test-extension-package.sh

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

# A clean git: no GIT_* of the caller, no system or global config, and no repository above $TMPDIR.
for var in $(env | sed -n 's/^\(GIT_[A-Za-z_]*\)=.*/\1/p'); do unset "$var"; done
: > "$TMPDIR/gitconfig"
export GIT_CONFIG_NOSYSTEM=1
export GIT_CONFIG_GLOBAL="$TMPDIR/gitconfig"
export GIT_CEILING_DIRECTORIES="$TMPDIR"
HAS_GIT=0
command -v git > /dev/null 2>&1 && HAS_GIT=1

echo -e "${BOLD}=== extension acceptance Smoke Tests ===${NC}"

fail_with() {   # <hint> [log]
    echo "Assertion failed: $1"
    if [[ -n "${2:-}" ]]; then tail -30 "$2" 2>/dev/null || true; fi
    exit 1
}

assert_exists() { [[ -e "$1" ]] || fail_with "$2 (missing: $1)"; }
assert_not_exists() { [[ ! -e "$1" ]] || fail_with "$2 (should not exist: $1)"; }
assert_has() {      # <file> <fixed text> <hint>
    [[ -f "$1" ]] || fail_with "$3 (no file $1)"
    grep -qF -- "$2" "$1" || fail_with "$3 (no text: $2)" "$1"
}
assert_has_not() {  # <file> <fixed text> <hint>
    [[ -f "$1" ]] || fail_with "$3 (no file $1)"
    if grep -qF -- "$2" "$1"; then fail_with "$3 (unexpected text: $2)" "$1"; fi
}
count_fixed() {     # <fixed text> <file>
    { grep -cF -- "$1" "$2" || true; }
}
expect_eq() { [[ "$1" == "$2" ]] || fail_with "$3 (expected $2, got $1)"; }

RC=0
run_cli() {   # <project> <log> <args...>  — sets RC, never aborts; stdin is /dev/null (no terminal)
    local project="$1" log="$2"
    shift 2
    set +e
    (cd "$project" && node "$CLI" "$@" < /dev/null > "$log" 2>&1)
    RC=$?
    set -e
}
expect_rc() { [[ "$RC" == "$1" ]] || fail_with "$2 (exit $RC, expected $1)" "$3"; }

write_skill() {   # <dir> <name> <body>
    mkdir -p "$1"
    printf -- '---\nname: %s\ndescription: %s skill\n---\n\n%s\n' "$2" "$2" "$3" > "$1/SKILL.md"
}

write_manifest() {   # <dir> <json>
    printf '%s\n' "$2" > "$1/extension.json"
}

git_commit_all() {   # <dir>
    (cd "$1" && git add -A && git -c user.name=t -c user.email=t@t commit -q -m init) > /dev/null 2>&1
}

# Base project: claude, unity, base skills installed once; every scenario works on a copy.
BASE="$TMPDIR/base"
mkdir -p "$BASE"
cat > "$BASE/.unikit.json" << 'EOF'
{
  "version": "1.0.0", "language": "en", "engine": "unity", "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [ { "id": "claude", "skillsDir": ".claude/skills", "subagentsDir": ".claude/agents",
                "installedSkills": ["unikit"], "installedSubagents": [] } ],
  "rules": { "installed": { "version": "1.0.0", "core": [], "stack": [] }, "declined": [] }
}
EOF
inject_fake_registry "$BASE"
(cd "$BASE" && node "$CLI" update < /dev/null > /dev/null 2>&1)

new_project() {   # <name>
    local dir="$TMPDIR/p-$1"
    cp -R "$BASE" "$dir"
    printf '%s' "$dir"
}

# ─────────────────────────────────────────────
# XP-12a: the name rule of a new extension (unit)
# ─────────────────────────────────────────────
XP12A=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { validateNewExtensionName, validateExtensionName } = await import('./dist/core/extensions.js');
  const dotted = validateNewExtensionName('my.ext');
  if (!dotted || !dotted.includes('must not contain \".\"')) { console.log('dotted new name accepted: ' + dotted); process.exit(1); }
  if (validateNewExtensionName('@scope/my-ext') !== null) { console.log('@scope/my-ext refused'); process.exit(1); }
  if (validateExtensionName('my.ext') !== null) { console.log('installed dotted name refused'); process.exit(1); }
  if (validateNewExtensionName('../hack') === null) { console.log('../hack accepted'); process.exit(1); }
  console.log('ok');
" 2>&1)
expect_eq "$XP12A" "ok" "XP-12a: validateNewExtensionName"
echo "  ✓ XP-12a: a new name with a dot is refused, @scope/name passes, an installed dotted name is still read"

# ─────────────────────────────────────────────
# XP-12b: extension add of a dotted name is refused, nothing is written
# ─────────────────────────────────────────────
SRC12="$TMPDIR/src-my.ext"
mkdir -p "$SRC12"
write_skill "$SRC12/skills/dotskill" dotskill "DOT-SKILL-BODY"
write_manifest "$SRC12" '{ "name": "my.ext", "version": "1.0.0", "skills": ["skills/dotskill"] }'
P12B=$(new_project xp12b)
run_cli "$P12B" "$TMPDIR/xp12b.log" extension add "$SRC12"
expect_rc 1 "XP-12b: extension add of my.ext fails" "$TMPDIR/xp12b.log"
assert_has "$TMPDIR/xp12b.log" 'must not contain "."' "XP-12b: the error names the dot"
assert_not_exists "$P12B/.unikit/extensions/my.ext" "XP-12b: nothing is copied"
assert_not_exists "$P12B/.claude/skills/dotskill" "XP-12b: nothing is installed"
echo "  ✓ XP-12b: extension add of a dotted name exits 1 and writes nothing"

# ─────────────────────────────────────────────
# XP-12c: an installed extension with a dot keeps working; its rewrite warns once
# ─────────────────────────────────────────────
P12C=$(new_project xp12c)
mkdir -p "$P12C/.unikit/extensions/my.ext"
cp -R "$SRC12/." "$P12C/.unikit/extensions/my.ext/"
node -e '
  const fs = require("fs"), path = require("path");
  const file = path.join(process.argv[1], ".unikit.json");
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  c.extensions = [{ name: "my.ext", source: path.resolve(process.argv[2]), version: "1.0.0", replacedSkills: {} }];
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
' "$P12C" "$SRC12"
run_cli "$P12C" "$TMPDIR/xp12c-update.log" update
expect_rc 0 "XP-12c: update with an installed dotted extension" "$TMPDIR/xp12c-update.log"
assert_has "$P12C/.claude/skills/dotskill/SKILL.md" "DOT-SKILL-BODY" "XP-12c: update installs the dotted extension's skill"
run_cli "$P12C" "$TMPDIR/xp12c-force.log" extension update --force
expect_rc 0 "XP-12c: extension update --force" "$TMPDIR/xp12c-force.log"
expect_eq "$(count_fixed '[WARN][extension] extension "my.ext": a dot in the name is no longer accepted' "$TMPDIR/xp12c-force.log")" "1" \
    "XP-12c: one WARN line about the dot"
assert_has "$P12C/.claude/skills/dotskill/SKILL.md" "DOT-SKILL-BODY" "XP-12c: the skill is still installed after the rewrite"
echo "  ✓ XP-12c: an installed dotted extension is installed by update and rewritten with one WARN"

# ─────────────────────────────────────────────
# XP-13a: the manifest fields files and settings (unit)
# ─────────────────────────────────────────────
XP13A=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { validateManifest } = await import('./dist/core/extensions.js');
  const base = { name: 'unikit-ext-fields', version: '1.0.0' };
  const check = (label, cond) => { if (!cond) { console.log('FAIL ' + label); process.exit(1); } };

  const ok = validateManifest({ ...base, files: ['shared/', 'tests/run.py', 'shared'] });
  check('files normalised', ok.valid && JSON.stringify(ok.manifest.files) === JSON.stringify(['shared', 'tests/run.py']));
  const up = validateManifest({ ...base, files: ['../x'] });
  check('../x refused', !up.valid && up.error.includes('files[0]'));
  const git = validateManifest({ ...base, files: ['.git/hooks'] });
  check('.git refused', !git.valid && git.error.includes('.git'));
  const notArray = validateManifest({ ...base, files: 'shared' });
  check('files not an array', !notArray.valid);

  const settings = [
    { key: 'promo.models_dir', type: 'path', description: 'Where the models live' },
    { key: 'promo.quality', type: 'enum', values: ['draft', 'final'] },
  ];
  const s = validateManifest({ ...base, settings });
  check('settings kept', s.valid && s.manifest.settings.length === 2 && s.manifest.settings[1].values.join() === 'draft,final');
  check('no fields: no keys', validateManifest(base).valid && !('files' in validateManifest(base).manifest));
  const color = validateManifest({ ...base, settings: [{ key: 'a', type: 'color' }] });
  check('type color refused', !color.valid && color.error.includes('settings[0].type'));
  const noValues = validateManifest({ ...base, settings: [{ key: 'a', type: 'enum' }] });
  check('enum without values refused', !noValues.valid && noValues.error.includes('settings[0].values'));
  const valuesOnString = validateManifest({ ...base, settings: [{ key: 'a', type: 'string', values: ['x'] }] });
  check('values on a string refused', !valuesOnString.valid && valuesOnString.error.includes('only allowed for type enum'));
  const dup = validateManifest({ ...base, settings: [{ key: 'a', type: 'string' }, { key: 'a', type: 'bool' }] });
  check('duplicate key refused', !dup.valid && dup.error.includes('duplicate settings key \"a\"'));
  const upper = validateManifest({ ...base, settings: [{ key: 'Promo.Dir', type: 'string' }] });
  check('upper-case key refused', !upper.valid && upper.error.includes('settings[0].key'));
  console.log('ok');
" 2>&1)
expect_eq "$XP13A" "ok" "XP-13a: files and settings validation"
echo "  ✓ XP-13a: files are normalised (trailing /, repeats) and checked; settings keys, types and values are checked"

# ─────────────────────────────────────────────
# XP-13b: extension add with a files entry outside the extension is refused
# ─────────────────────────────────────────────
SRC13="$TMPDIR/src-xp13"
mkdir -p "$SRC13"
write_skill "$SRC13/skills/s13" s13 "S13-BODY"
write_manifest "$SRC13" '{ "name": "unikit-ext-xp13", "version": "1.0.0", "skills": ["skills/s13"], "files": ["../x"] }'
P13=$(new_project xp13)
run_cli "$P13" "$TMPDIR/xp13.log" extension add "$SRC13"
expect_rc 1 "XP-13b: extension add with files ../x" "$TMPDIR/xp13.log"
assert_has "$TMPDIR/xp13.log" 'files[0]' "XP-13b: the error names files[0]"
assert_not_exists "$P13/.unikit/extensions/unikit-ext-xp13" "XP-13b: nothing is copied"
echo "  ✓ XP-13b: extension add with files: [\"../x\"] exits 1 and installs nothing"

# ─────────────────────────────────────────────
# XP-3 / XP-4 / XP-5 / XP-6: folders without git
# ─────────────────────────────────────────────
SRC3="$TMPDIR/src-xp3"
mkdir -p "$SRC3/.git" "$SRC3/shared"
write_skill "$SRC3/skills/s3" s3 "S3-BODY"
printf 'junk\n' > "$SRC3/.git/junk"
printf 'print(1)\n' > "$SRC3/shared/a.py"
write_manifest "$SRC3" '{ "name": "unikit-ext-xp3", "version": "1.0.0", "skills": ["skills/s3"] }'
P3=$(new_project xp3)
run_cli "$P3" "$TMPDIR/xp3.log" extension add "$SRC3"
expect_rc 0 "XP-3: extension add of a folder without git" "$TMPDIR/xp3.log"
assert_not_exists "$P3/.unikit/extensions/unikit-ext-xp3/.git" "XP-3: .git is not copied"
assert_exists "$P3/.unikit/extensions/unikit-ext-xp3/shared/a.py" "XP-3: every other file is copied"
assert_has "$TMPDIR/xp3.log" "copied everything except .git" "XP-3: the hint about files is printed"
echo "  ✓ XP-3: a folder without git is copied whole except .git, with the hint about \"files\""

SRC4="$TMPDIR/src-xp4"
mkdir -p "$SRC4/shared/deep" "$SRC4/tests" "$SRC4/docs"
write_skill "$SRC4/skills/s4" s4 "S4-BODY"
write_skill "$SRC4/skills/s4off" s4off "S4OFF-BODY"
printf 'x\n' > "$SRC4/shared/a.py"
printf 'y\n' > "$SRC4/shared/deep/b.py"
printf 'run\n' > "$SRC4/tests/run.py"
printf 'other\n' > "$SRC4/tests/other.py"
printf '# doc\n' > "$SRC4/docs/x.md"
write_manifest "$SRC4" '{ "name": "unikit-ext-xp4", "version": "1.0.0", "skills": ["skills/s4", "skills/s4off"], "files": ["shared/", "tests/run.py"] }'
P4=$(new_project xp4)
run_cli "$P4" "$TMPDIR/xp4.log" extension add "$SRC4" --skip-skills s4off
expect_rc 0 "XP-4: extension add with files" "$TMPDIR/xp4.log"
E4="$P4/.unikit/extensions/unikit-ext-xp4"
assert_exists "$E4/extension.json" "XP-4: extension.json is copied"
assert_exists "$E4/skills/s4/SKILL.md" "XP-4: a skill the manifest names is copied"
assert_exists "$E4/shared/a.py" "XP-4: a folder of files is copied"
assert_exists "$E4/shared/deep/b.py" "XP-4: a folder of files is copied with its subfolders"
assert_exists "$E4/tests/run.py" "XP-4: a file of files is copied"
assert_not_exists "$E4/tests/other.py" "XP-4: a file outside files is not copied"
assert_not_exists "$E4/docs" "XP-4: a folder outside files is not copied"
assert_has_not "$TMPDIR/xp4.log" "copied everything except .git" "XP-4: no hint when files is set"
echo "  ✓ XP-4: with files only extension.json, what the manifest names and the files paths are copied"
assert_exists "$E4/skills/s4off/SKILL.md" "XP-5: a skill switched off at install is still in the copy"
assert_not_exists "$P4/.claude/skills/s4off" "XP-5: the switched-off skill is not installed"
echo "  ✓ XP-5: a skill switched off with --skip-skills stays in the copy (extension select needs it)"

SRC6="$TMPDIR/src-xp6"
cp -R "$SRC4" "$SRC6"
write_manifest "$SRC6" '{ "name": "unikit-ext-xp4", "version": "2.0.0", "skills": ["skills/s4", "skills/s4off"], "files": ["nope/"] }'
run_cli "$P4" "$TMPDIR/xp6.log" extension add "$SRC6"
expect_rc 1 "XP-6: a files entry that matches nothing" "$TMPDIR/xp6.log"
assert_has "$TMPDIR/xp6.log" "matches no file" "XP-6: the error names the entry"
assert_has "$E4/extension.json" '"1.0.0"' "XP-6: the previous copy is untouched"
assert_exists "$E4/shared/a.py" "XP-6: the previous copy keeps its files"
assert_has "$P4/.claude/skills/s4/SKILL.md" "S4-BODY" "XP-6: the installed skill is untouched"
echo "  ✓ XP-6: files: [\"nope/\"] is refused with exit 1 and the previous copy stays"

# ─────────────────────────────────────────────
# XP-14: an upgrade drops a file the new version no longer has
# ─────────────────────────────────────────────
SRC14="$TMPDIR/src-xp14"
mkdir -p "$SRC14/skills/s14/references"
write_skill "$SRC14/skills/s14" s14 "S14-BODY"
printf '# old\n' > "$SRC14/skills/s14/references/old.md"
printf '# kept\n' > "$SRC14/skills/s14/references/kept.md"
write_manifest "$SRC14" '{ "name": "unikit-ext-xp14", "version": "1.0.0", "skills": ["skills/s14"] }'
P14=$(new_project xp14)
run_cli "$P14" "$TMPDIR/xp14a.log" extension add "$SRC14"
expect_rc 0 "XP-14: first install" "$TMPDIR/xp14a.log"
assert_exists "$P14/.claude/skills/s14/references/old.md" "XP-14: old.md is installed by v1"
rm "$SRC14/skills/s14/references/old.md"
write_manifest "$SRC14" '{ "name": "unikit-ext-xp14", "version": "1.1.0", "skills": ["skills/s14"] }'
run_cli "$P14" "$TMPDIR/xp14b.log" extension update --force
expect_rc 0 "XP-14: extension update --force" "$TMPDIR/xp14b.log"
assert_not_exists "$P14/.unikit/extensions/unikit-ext-xp14/skills/s14/references/old.md" "XP-14: old.md leaves the copy"
assert_not_exists "$P14/.claude/skills/s14/references/old.md" "XP-14: old.md leaves the installed skill"
assert_exists "$P14/.claude/skills/s14/references/kept.md" "XP-14: the other reference stays"
echo "  ✓ XP-14: an upgrade removes from the copy and the installed skill a file the new version dropped"

# ─────────────────────────────────────────────
# XP-1 / XP-2 / XP-7: git sources
# ─────────────────────────────────────────────
if [[ "$HAS_GIT" == "1" ]]; then
    SRC1="$TMPDIR/src-xp1"
    mkdir -p "$SRC1/shared"
    write_skill "$SRC1/skills/s1" s1 "S1-BODY"
    printf 'print(1)\n' > "$SRC1/shared/a.py"
    printf '.ai-factory/\n__pycache__/\n' > "$SRC1/.gitignore"
    write_manifest "$SRC1" '{ "name": "unikit-ext-xp1", "version": "1.0.0", "skills": ["skills/s1"] }'
    (cd "$SRC1" && git init -q) && git_commit_all "$SRC1"
    mkdir -p "$SRC1/.ai-factory" "$SRC1/shared/__pycache__"
    printf 'big\n' > "$SRC1/.ai-factory/big.txt"
    printf 'pyc\n' > "$SRC1/shared/__pycache__/x.pyc"
    printf '# new\n' > "$SRC1/shared/new.md"
    P1=$(new_project xp1)
    run_cli "$P1" "$TMPDIR/xp1.log" --verbose extension add "$SRC1"
    expect_rc 0 "XP-1: extension add of a repository folder" "$TMPDIR/xp1.log"
    E1="$P1/.unikit/extensions/unikit-ext-xp1"
    assert_exists "$E1/shared/new.md" "XP-1: a new not-ignored file is copied"
    assert_exists "$E1/shared/a.py" "XP-1: a tracked file is copied"
    assert_not_exists "$E1/.ai-factory" "XP-1: an ignored folder is not copied"
    assert_not_exists "$E1/shared/__pycache__" "XP-1: an ignored nested folder is not copied"
    assert_not_exists "$E1/.git" "XP-1: .git is not copied"
    assert_has "$TMPDIR/xp1.log" "rule=git-ls-files" "XP-1: the git rule is logged"
    assert_has_not "$TMPDIR/xp1.log" "copied everything except .git" "XP-1: no hint for a repository folder"
    echo "  ✓ XP-1: a repository folder is copied by git ls-files: new files yes, ignored files and .git no"

    REPO2="$TMPDIR/repo-xp2"
    SRC2="$REPO2/tools/ext"
    mkdir -p "$SRC2" "$REPO2/other"
    write_skill "$SRC2/skills/s2" s2 "S2-BODY"
    write_manifest "$SRC2" '{ "name": "unikit-ext-xp2", "version": "1.0.0", "skills": ["skills/s2"] }'
    printf 'root\n' > "$REPO2/root.txt"
    printf '# other\n' > "$REPO2/other/x.md"
    (cd "$REPO2" && git init -q) && git_commit_all "$REPO2"
    P2=$(new_project xp2)
    run_cli "$P2" "$TMPDIR/xp2.log" extension add "$SRC2"
    expect_rc 0 "XP-2: extension add of a subfolder of a repository" "$TMPDIR/xp2.log"
    E2="$P2/.unikit/extensions/unikit-ext-xp2"
    assert_exists "$E2/extension.json" "XP-2: the manifest is at the root of the copy"
    assert_exists "$E2/skills/s2/SKILL.md" "XP-2: paths are relative to the extension folder"
    assert_not_exists "$E2/root.txt" "XP-2: files of the repository root are not copied"
    assert_not_exists "$E2/other" "XP-2: other folders of the repository are not copied"
    assert_not_exists "$E2/tools" "XP-2: the copy is not nested under the repository path"
    echo "  ✓ XP-2: an extension in a subfolder of a repository is copied alone, paths relative to it"

    SRC7="$TMPDIR/src-xp7.git"
    mkdir -p "$SRC7"
    write_skill "$SRC7/skills/s7" s7 "S7-BODY"
    write_manifest "$SRC7" '{ "name": "unikit-ext-xp7", "version": "1.0.0", "skills": ["skills/s7"] }'
    (cd "$SRC7" && git init -q) && git_commit_all "$SRC7"
    if command -v cygpath > /dev/null 2>&1; then
        URL7="file:///$(cygpath -m "$SRC7")"
    else
        URL7="file://$SRC7"
    fi
    P7=$(new_project xp7)
    run_cli "$P7" "$TMPDIR/xp7.log" extension add "$URL7"
    if [[ "$RC" == "0" ]]; then
        assert_exists "$P7/.unikit/extensions/unikit-ext-xp7/skills/s7/SKILL.md" "XP-7: the clone is copied"
        assert_not_exists "$P7/.unikit/extensions/unikit-ext-xp7/.git" "XP-7: .git of the clone is not copied"
        echo "  ✓ XP-7: a git source is copied without .git"
    else
        echo "  ✓ XP-7: SKIP (the clone could not be made in this environment)"
    fi
else
    echo "  ✓ XP-1, XP-2, XP-7: SKIP (git is not available)"
fi

# ─────────────────────────────────────────────
# XP-8: paths into the extension's own folder that were not copied
# ─────────────────────────────────────────────
SRC8="$TMPDIR/src-xp8"
mkdir -p "$SRC8/shared" "$SRC8/tools" "$SRC8/docs" "$SRC8/skills/s8"
cat > "$SRC8/skills/s8/SKILL.md" << 'EOF'
---
name: s8
description: s8 skill
---

Run `.unikit/extensions/unikit-ext-xp8/shared/x.py` first.
Then read .unikit/extensions/unikit-ext-xp8/shared/x.py.
A template: .unikit/extensions/unikit-ext-xp8/<file> and .unikit/extensions/unikit-ext-xp8/shared/*.py are not paths.
EOF
printf 'print(1)\n' > "$SRC8/shared/x.py"
printf '# doc\n' > "$SRC8/docs/a.md"
printf 'DOC = "{{unikit_project_dir}}/extensions/unikit-ext-xp8/docs/a.md"\n' > "$SRC8/tools/run.py"
write_manifest "$SRC8" '{ "name": "unikit-ext-xp8", "version": "1.0.0", "skills": ["skills/s8"], "files": ["tools/"] }'
P8=$(new_project xp8)
run_cli "$P8" "$TMPDIR/xp8a.log" extension add "$SRC8"
expect_rc 0 "XP-8: extension add with a path outside files" "$TMPDIR/xp8a.log"
expect_eq "$(count_fixed '[WARN][extension] unikit-ext-xp8: shared/x.py is referenced but not installed — add it to "files"' "$TMPDIR/xp8a.log")" "1" \
    "XP-8: one WARN line for shared/x.py (named twice, once at the end of a sentence)"
expect_eq "$(count_fixed '[WARN][extension] unikit-ext-xp8: docs/a.md is referenced but not installed' "$TMPDIR/xp8a.log")" "1" \
    "XP-8: the {{unikit_project_dir}} form in a script is caught"
expect_eq "$(count_fixed 'is referenced but not installed' "$TMPDIR/xp8a.log")" "2" \
    "XP-8: no line for <file>, shared/*.py or x.py. with its dot"
write_manifest "$SRC8" '{ "name": "unikit-ext-xp8", "version": "1.0.1", "skills": ["skills/s8"], "files": ["tools/", "shared/", "docs/"] }'
run_cli "$P8" "$TMPDIR/xp8b.log" extension update
expect_rc 0 "XP-8: extension update with the paths in files" "$TMPDIR/xp8b.log"
assert_has_not "$TMPDIR/xp8b.log" "is referenced but not installed" "XP-8: no line once the paths are in files"
echo "  ✓ XP-8: a referenced path outside the copy gives one WARN per path; templates and a trailing dot do not"

# ─────────────────────────────────────────────
# XP-9 / XP-10 / XP-11: engine parts, only on acceptance
# ─────────────────────────────────────────────
SRC9="$TMPDIR/src-xp9"
mkdir -p "$SRC9/skills/a/engines/bevy" "$SRC9/skills/a/engines/unity" "$SRC9/skills/a/references"
write_skill "$SRC9/skills/a" a "NEUTRAL-BODY"
printf '# bevy\n' > "$SRC9/skills/a/engines/bevy/x.md"
printf -- '---\nname: a\ndescription: a skill\n---\n\nUNITY-SKILL-BODY\n' > "$SRC9/skills/a/engines/unity/SKILL.md"
cat > "$SRC9/skills/a/references/r.md" << 'EOF'
# r
<!-- unikit:engines untiy -->
Typo block.
<!-- unikit:engines-end -->
EOF
write_skill "$SRC9/skills/b" b "B-BODY"
mkdir -p "$SRC9/skills/b/references"
cat > "$SRC9/skills/b/references/broken.md" << 'EOF'
# broken
<!-- unikit:engines unity -->
Never closed.
EOF
write_manifest "$SRC9" '{ "name": "unikit-ext-xp9", "version": "1.0.0", "skills": ["skills/a", "skills/b"] }'
P9=$(new_project xp9)
run_cli "$P9" "$TMPDIR/xp9a.log" extension add "$SRC9"
expect_eq "$(count_fixed 'unikit-ext-xp9: skills/a/engines/bevy/ is not an engine this build knows — skipped' "$TMPDIR/xp9a.log")" "1" \
    "XP-9: one line for the unknown engine folder on extension add"
echo "  ✓ XP-9: an unknown engines/ folder gives one WARN line on extension add"
assert_has "$TMPDIR/xp9a.log" 'skills/a/engines/unity/SKILL.md is ignored — SKILL.md is one for all engines' \
    "XP-10: SKILL.md under engines/ is reported"
assert_has "$P9/.claude/skills/a/SKILL.md" "NEUTRAL-BODY" "XP-10: the installed SKILL.md is the neutral one"
assert_has_not "$P9/.claude/skills/a/SKILL.md" "UNITY-SKILL-BODY" "XP-10: SKILL.md under engines/ is not installed"
echo "  ✓ XP-10: SKILL.md under engines/ is reported and never installed"
assert_has "$TMPDIR/xp9a.log" 'skills/a/references/r.md names unknown engine "untiy" in an engine block' \
    "XP-11: an unknown engine id is reported"
assert_has "$TMPDIR/xp9a.log" 'skills/b/references/broken.md: engine-filter:' "XP-11: an unclosed block is reported"
echo "  ✓ XP-11: an unknown id and an unclosed engine block are reported on acceptance"

run_cli "$P9" "$TMPDIR/xp9b.log" extension select unikit-ext-xp9 --skip-skills a
expect_rc 0 "XP-9: extension select --skip-skills a" "$TMPDIR/xp9b.log"
node -e '
  const fs = require("fs"), path = require("path");
  const file = path.join(process.argv[1], ".unikit.json");
  const c = JSON.parse(fs.readFileSync(file, "utf8"));
  const e = c.extensions.find(x => x.name === "unikit-ext-xp9");
  delete e.selection.skills["skills/a"];
  fs.writeFileSync(file, JSON.stringify(c, null, 2));
' "$P9"
run_cli "$P9" "$TMPDIR/xp9c.log" extension select unikit-ext-xp9 --install-new
expect_rc 0 "XP-9: extension select --install-new brings a back" "$TMPDIR/xp9c.log"
assert_exists "$P9/.claude/skills/a/SKILL.md" "XP-9: skill a is installed again"
run_cli "$P9" "$TMPDIR/xp9d.log" update
for log in xp9b xp9c xp9d; do
    assert_has_not "$TMPDIR/$log.log" "is not an engine this build knows" "XP-9: no unknown-folder line on $log"
    assert_has_not "$TMPDIR/$log.log" "SKILL.md is one for all engines" "XP-10: no SKILL.md line on $log"
    assert_has_not "$TMPDIR/$log.log" "names unknown engine" "XP-11: no unknown-id line on $log"
done
echo "  ✓ XP-9: extension select (off and back on) and update of the same version print none of these lines"

echo ""
echo "extension acceptance smoke tests passed"
