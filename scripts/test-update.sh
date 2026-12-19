#!/bin/bash
# Smoke tests: validates unikit-ai update status model and --force behavior
# Usage: ./scripts/test-update.sh
#
# Scope note — rules coverage:
# The detailed `rules install` / `rules sync` / `rules status` /
# `rules registry` assertions live in scripts/test-rules-*.sh. The
# rule-file assertions that remain in this file check that `update`
# correctly integrates with syncRulesState (seeded rules survive
# update, engine switch refreshes per-engine rules, zero-agent update
# still runs sync). Those are end-to-end update smoke, not duplicated
# `rules *` CLI coverage.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Ensure the bundled rules snapshot exists (rules-registry/ is not tracked in
# git; it is cloned on demand by scripts/download-rules.sh).
if [ ! -f "$ROOT_DIR/rules-registry/manifest.json" ]; then
  bash "$SCRIPT_DIR/download-rules.sh"
fi

# Shared rule-id fixtures (canonical lowercase-hyphen).
# shellcheck source=./test-fixtures.sh
source "$SCRIPT_DIR/test-fixtures.sh"

TMPDIR=$(mktemp -d)

# Test 30h doctors a fixture MCP config in place; FIXTURE_JSON names it and
# FIXTURE_JSON_BACKUP the copy it has to be restored from. Restoring it belongs in the
# trap and not only next to the test: `set -e` aborts on the first failed assertion, and
# TWO assertions sit between the doctoring and the inline restore. The fixture is a
# git-tracked file, so an abort in that window leaves the working tree dirty — and the
# next run copies the doctored file as its own "pristine" backup, so the failure comes
# back one run later wearing the mask of a removal-branch bug.
FIXTURE_JSON=""
FIXTURE_JSON_BACKUP=""
restore_package_state() {
    # First statement, so it captures the status that triggered the trap rather than the
    # status of anything this function does.
    local exit_code=$?
    if [[ -n "$FIXTURE_JSON" && -n "$FIXTURE_JSON_BACKUP" && -f "$FIXTURE_JSON_BACKUP" ]]; then
        cp "$FIXTURE_JSON_BACKUP" "$FIXTURE_JSON"
    fi
    # A failing run gets the engine-bridge evidence dumped before the temp tree goes: the
    # assertion that aborted printed one path and nothing about the state around it.
    if [[ $exit_code -ne 0 ]]; then
        dump_mcp_state "$TMPDIR"
    fi
    rm -rf "$TMPDIR"
}
# INT/TERM as well as EXIT: an interrupted run that skipped this would leave a doctored
# fixture in the WORKING TREE and `$TMPDIR` behind, and on a failure would take the
# engine-mcp evidence with it — the dump is the only state the aborting assertion does
# not print. The restore runs before the `rm -rf`: the backup lives inside `$TMPDIR`.
trap restore_package_state EXIT INT TERM

PROJECT_DIR="$TMPDIR/update-smoke"
mkdir -p "$PROJECT_DIR"

# Ensure dist/ is up to date for CLI smoke tests (skipped when parent built).
ensure_build

# seed_rule / assert_contains / assert_exists / assert_not_exists now live
# in test-fixtures.sh (sourced above).

# Seed a .unikit.json with some installed skills (including a nonexistent one)
cat > "$PROJECT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": {
    "servers": {}
  },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-nonexistent"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": {
      "version": "1.0.0",
      "modules": {
        "code": {
          "core": ["code-style", "design-principles", "folders-structure", "performance", "testing"],
          "stack": ["unitask", "r3"]
        }
      }
    }
  }
}
EOF
inject_fake_registry "$PROJECT_DIR"

run_update() {
  local mode="$1"
  local output_file="$2"
  if [[ "$mode" == "force" ]]; then
    (cd "$PROJECT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update --force > "$output_file" 2>&1)
  else
    (cd "$PROJECT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$output_file" 2>&1)
  fi
}

FIRST_OUTPUT="$TMPDIR/update-first.log"
SECOND_OUTPUT="$TMPDIR/update-second.log"
FORCE_OUTPUT="$TMPDIR/update-force.log"

# Seed core rule files so syncRulesState discovers them as source=local and
# regenerates RULES_INDEX.md. Without this, Phase 1 would scrub the config
# state (empty disk → empty entries) and the assertions below would fail.
seed_rule "$PROJECT_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
seed_rule "$PROJECT_DIR" unity core "$CORE_RULE_UNITY_DESIGN_PRINCIPLES"
seed_rule "$PROJECT_DIR" unity stack "$STACK_RULE_UNITY_UNITASK"

# ─────────────────────────────────────────────
# Test 1: First update - repair missing managed state, remove nonexistent skill
# ─────────────────────────────────────────────
run_update normal "$FIRST_OUTPUT"
assert_contains "$FIRST_OUTPUT" "\[claude\] Skills status:" "status section must be printed"
assert_contains "$FIRST_OUTPUT" "changed: [0-9]+" "changed counter must be printed"
assert_contains "$FIRST_OUTPUT" "skipped: [0-9]+" "skipped counter must be printed"
assert_contains "$FIRST_OUTPUT" "removed: [0-9]+" "removed counter must be printed"
assert_contains "$FIRST_OUTPUT" "unikit-nonexistent .removed from package." "removed package skill must be reported"
assert_contains "$FIRST_OUTPUT" "WARN: managed state recovered" "managed state recovery warning expected on first run"

# Skills should be installed on disk
assert_exists "$PROJECT_DIR/.claude/skills/unikit/SKILL.md" "unikit skill must be installed"
assert_exists "$PROJECT_DIR/.claude/skills/unikit-plan/SKILL.md" "unikit-plan skill must be installed"

# Subagents SHOULD be installed for claude (supportsSubagents: true)
assert_exists "$PROJECT_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent files must be installed for claude"

# Rules should be installed
assert_exists "$PROJECT_DIR/.unikit/memory/code/core/${CORE_RULE_UNITY_CODE_STYLE}.md" "core rule must be installed"
assert_exists "$PROJECT_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_UNITASK}.md" "stack rule must be installed"
assert_exists "$PROJECT_DIR/.unikit/memory/code/RULES_INDEX.md" "RULES_INDEX.md must be generated"

# Engine templates should be installed
assert_exists "$PROJECT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" "ENGINE_RULES.md must be installed for unikit"

# Managed state should be persisted
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const m = c.agents[0].managedSkills || {};
  if (!m['unikit'] || !m['unikit-plan']) { process.exit(1); }
" "$PROJECT_DIR/.unikit.json"

echo "  ✓ first update: status, removal, managed state, file installation, engine templates"

# ─────────────────────────────────────────────
# Test 2: Second update - should converge to unchanged
# ─────────────────────────────────────────────
run_update normal "$SECOND_OUTPUT"
assert_contains "$SECOND_OUTPUT" "unchanged: [0-9]+" "unchanged counter must be printed"
assert_contains "$SECOND_OUTPUT" "changed: 0" "second run should not report changed skills in steady state"

echo "  ✓ second update: idempotent (changed: 0)"

# ─────────────────────────────────────────────
# Test 3: Force update - should report force mode and changed entries
# ─────────────────────────────────────────────
run_update force "$FORCE_OUTPUT"
assert_contains "$FORCE_OUTPUT" "Force mode enabled" "force mode banner expected"
assert_contains "$FORCE_OUTPUT" "changed: [0-9]+" "force run should report changed skills"
assert_contains "$FORCE_OUTPUT" "force reinstall" "force reason should be visible"

echo "  ✓ force update: force mode reported, skills reinstalled"

# ─────────────────────────────────────────────
# Test 4: Nonexistent skill should be removed from config
# ─────────────────────────────────────────────
STILL_HAS_NONEXISTENT=$(node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const skills = c.agents[0].installedSkills || [];
  console.log(skills.includes('unikit-nonexistent') ? 'yes' : 'no');
" "$PROJECT_DIR/.unikit.json")

if [[ "$STILL_HAS_NONEXISTENT" == "no" ]]; then
  echo "  ✓ nonexistent skill removed from config"
else
  echo "Assertion failed: unikit-nonexistent should be removed from installedSkills"
  exit 1
fi

# ─────────────────────────────────────────────
# Test 5: Drift detection - local modifications trigger warning and reinstall
# ─────────────────────────────────────────────
DRIFT_OUTPUT="$TMPDIR/update-drift.log"

# Modify installed skill to simulate local edits
echo "<!-- local edit -->" >> "$PROJECT_DIR/.claude/skills/unikit/SKILL.md"

run_update normal "$DRIFT_OUTPUT"
assert_contains "$DRIFT_OUTPUT" "Local modifications detected" "drift warning must be printed"
assert_contains "$DRIFT_OUTPUT" "unikit" "drifted skill name must appear in output"

# Verify the local edit was overwritten (file should not contain our marker)
if grep -q "<!-- local edit -->" "$PROJECT_DIR/.claude/skills/unikit/SKILL.md"; then
  echo "Assertion failed: drifted skill should be overwritten by update"
  exit 1
fi

echo "  ✓ drift detection: warning printed, skill restored"

# ─────────────────────────────────────────────
# Test 6: Engine template drift detection
# ─────────────────────────────────────────────
TEMPLATE_DRIFT_OUTPUT="$TMPDIR/update-template-drift.log"

# Modify the ENGINE_RULES.md to simulate template drift
echo "<!-- template drift -->" >> "$PROJECT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md"

run_update normal "$TEMPLATE_DRIFT_OUTPUT"

# After update, the drifted template should be restored
if grep -q "<!-- template drift -->" "$PROJECT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md"; then
  echo "Assertion failed: drifted ENGINE_RULES.md should be restored by update"
  exit 1
fi

echo "  ✓ engine template drift: ENGINE_RULES.md restored after modification"

# ─────────────────────────────────────────────
# Test 7: Backward compat update - old MCP format + missing engine
# ─────────────────────────────────────────────
COMPAT_DIR="$TMPDIR/update-compat"
mkdir -p "$COMPAT_DIR"

# Old config format: no engine, no version bump, and the pre-2.0.0 MCP shape.
# The `servers` ARRAY here is deliberate and must stay an array: this fixture is
# what exercises the `mcp-servers-map` migration end to end (a sweep that
# "modernizes" it to `{}` silently removes the only coverage of that step on the
# update path). The missing `engine` field is deliberate too — the migration has
# to fall back to the same default the loader uses.
cat > "$COMPAT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engineBridges": {"selected": {}},
  "mcp": {
    "servers": []
  },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": {
      "version": "1.0.0",
      "modules": {
        "code": {
          "core": ["code-style"],
          "stack": []
        }
      }
    }
  }
}
EOF

seed_rule "$COMPAT_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
COMPAT_OUTPUT="$TMPDIR/update-compat.log"
(cd "$COMPAT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$COMPAT_OUTPUT" 2>&1)

# Should default to unity engine
assert_contains "$COMPAT_OUTPUT" "Engine: unity" "backward compat should show unity engine"

# Should preserve the seeded core rule (sync tags it as source=local).
assert_exists "$COMPAT_DIR/.unikit/memory/code/core/${CORE_RULE_UNITY_CODE_STYLE}.md" "backward compat: core rule present"

# Config should now have engine and new MCP format
COMPAT_ENGINE=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(c.engine || 'missing');
" "$COMPAT_DIR/.unikit.json")

# The end state is the `key -> code` MAP: an array means the migration never
# ran (or ran and bailed), which is the failure this probe exists to catch.
COMPAT_MCP=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const mcp = c.mcp;
  const servers = mcp && mcp.servers;
  if (!servers || Array.isArray(servers) || typeof servers !== 'object') { console.log('old'); process.exit(0); }
  console.log('new-global');
" "$COMPAT_DIR/.unikit.json")

if [[ "$COMPAT_ENGINE" == "unity" && "$COMPAT_MCP" == "new-global" ]]; then
  echo "  ✓ backward compat: engine defaulted to unity, mcp.servers migrated array -> map"
else
  echo "Assertion failed: backward compat - engine=$COMPAT_ENGINE (expected unity), mcp=$COMPAT_MCP (expected new-global)"
  exit 1
fi

# ─────────────────────────────────────────────
# Test 8: Subagent hash-based update (claude agent)
# ─────────────────────────────────────────────
CLAUDE_DIR="$TMPDIR/update-claude"
mkdir -p "$CLAUDE_DIR"

cat > "$CLAUDE_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$CLAUDE_DIR"

seed_rule "$CLAUDE_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
CLAUDE_OUTPUT="$TMPDIR/update-claude.log"
(cd "$CLAUDE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$CLAUDE_OUTPUT" 2>&1)

# Subagent files should be installed
assert_exists "$CLAUDE_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be installed for claude"

# managedSubagents hash state should be persisted
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const m = c.agents[0].managedSubagents || {};
  if (!m['unikit-architecture-sidecar'] || !m['unikit-architecture-sidecar'].sourceHash || !m['unikit-architecture-sidecar'].installedHash) {
    console.error('managedSubagents missing for unikit-architecture-sidecar');
    process.exit(1);
  }
" "$CLAUDE_DIR/.unikit.json"

# Second update should be idempotent (no changes)
CLAUDE_SECOND="$TMPDIR/update-claude-second.log"
(cd "$CLAUDE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$CLAUDE_SECOND" 2>&1)
assert_contains "$CLAUDE_SECOND" "Subagents updated" "subagent update confirmation expected"

echo "  ✓ subagent hash tracking: installed, hash persisted, idempotent"

# ─────────────────────────────────────────────
# Test 9: source-hash-changed triggers reinstall
# ─────────────────────────────────────────────
HASH_DIR="$TMPDIR/update-hash"
mkdir -p "$HASH_DIR"

cat > "$HASH_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$HASH_DIR"

# First run to build managed state
HASH_FIRST="$TMPDIR/update-hash-first.log"
(cd "$HASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$HASH_FIRST" 2>&1)

# Tamper sourceHash for unikit to simulate a package update
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  c.agents[0].managedSkills['unikit'].sourceHash = 'fake-hash-000';
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$HASH_DIR/.unikit.json"

HASH_OUTPUT="$TMPDIR/update-hash-changed.log"
(cd "$HASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$HASH_OUTPUT" 2>&1)

assert_contains "$HASH_OUTPUT" "source changed" "source-hash-changed must report 'source changed' reason"
assert_contains "$HASH_OUTPUT" "Changed:" "Changed section must be printed"
assert_contains "$HASH_OUTPUT" "unikit" "unikit skill must appear in changed list"

echo "  ✓ source-hash-changed: tampered hash triggers reinstall with 'source changed' reason"

# ─────────────────────────────────────────────
# Test 10: missing-installed-artifact recovery
# ─────────────────────────────────────────────
ARTIFACT_DIR="$TMPDIR/update-artifact"
mkdir -p "$ARTIFACT_DIR"

cat > "$ARTIFACT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$ARTIFACT_DIR"

# First run to install and build managed state
ARTIFACT_FIRST="$TMPDIR/update-artifact-first.log"
(cd "$ARTIFACT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ARTIFACT_FIRST" 2>&1)
assert_exists "$ARTIFACT_DIR/.claude/skills/unikit/SKILL.md" "unikit must be installed before artifact test"

# Delete the skill directory to simulate missing artifact
rm -rf "$ARTIFACT_DIR/.claude/skills/unikit"

ARTIFACT_OUTPUT="$TMPDIR/update-artifact-recovery.log"
(cd "$ARTIFACT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ARTIFACT_OUTPUT" 2>&1)

assert_contains "$ARTIFACT_OUTPUT" "managed state recovered" "missing artifact must trigger recovery warning"
assert_contains "$ARTIFACT_OUTPUT" "artifact missing" "missing artifact reason text must appear"
assert_exists "$ARTIFACT_DIR/.claude/skills/unikit/SKILL.md" "unikit must be reinstalled after artifact recovery"

echo "  ✓ missing-installed-artifact: deleted skill recovered with 'artifact missing' reason"

# ─────────────────────────────────────────────
# Test 11: subagent drift detection
# ─────────────────────────────────────────────
SA_DRIFT_DIR="$TMPDIR/update-sa-drift"
mkdir -p "$SA_DRIFT_DIR"

cat > "$SA_DRIFT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SA_DRIFT_DIR"

# First run to install subagent and build managed state
SA_DRIFT_FIRST="$TMPDIR/update-sa-drift-first.log"
(cd "$SA_DRIFT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_DRIFT_FIRST" 2>&1)
assert_exists "$SA_DRIFT_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be installed before drift test"

# Save original content for comparison
ORIGINAL_SA_CONTENT=$(cat "$SA_DRIFT_DIR/.claude/agents/unikit-architecture-sidecar.md")

# Modify the subagent file to simulate local edits
echo "<!-- local subagent edit -->" >> "$SA_DRIFT_DIR/.claude/agents/unikit-architecture-sidecar.md"

SA_DRIFT_OUTPUT="$TMPDIR/update-sa-drift.log"
(cd "$SA_DRIFT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_DRIFT_OUTPUT" 2>&1)

# Verify warning was printed (console.warn goes to stderr, captured via 2>&1)
assert_contains "$SA_DRIFT_OUTPUT" "Local modifications detected in subagent" "subagent drift warning must be printed"

# Verify the file was restored (local edit overwritten)
if grep -q "<!-- local subagent edit -->" "$SA_DRIFT_DIR/.claude/agents/unikit-architecture-sidecar.md"; then
  echo "Assertion failed: drifted subagent should be overwritten by update"
  exit 1
fi

echo "  ✓ subagent drift: warning printed, subagent file restored"

# ─────────────────────────────────────────────
# Test 12: multi-agent update
# ─────────────────────────────────────────────
MULTI_DIR="$TMPDIR/update-multi"
mkdir -p "$MULTI_DIR"

cat > "$MULTI_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    },
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    },
    {
      "id": "antigravity",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$MULTI_DIR"

MULTI_OUTPUT="$TMPDIR/update-multi.log"
(cd "$MULTI_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MULTI_OUTPUT" 2>&1)

# Both agents must have per-agent status sections
assert_contains "$MULTI_OUTPUT" "\[claude\] Skills status:" "claude agent status section must be printed"
assert_contains "$MULTI_OUTPUT" "\[codex\] Skills status:" "codex agent status section must be printed"
assert_contains "$MULTI_OUTPUT" "\[antigravity\] Skills status:" "antigravity agent status section must be printed"

# All three agents must have skills installed on disk
assert_exists "$MULTI_DIR/.claude/skills/unikit/SKILL.md" "claude must have unikit skill installed"
assert_exists "$MULTI_DIR/.codex/skills/unikit/SKILL.md" "codex must have unikit skill installed"
assert_exists "$MULTI_DIR/.agents/skills/unikit/SKILL.md" "antigravity must have unikit skill installed"

# Claude should also have subagent installed
assert_exists "$MULTI_DIR/.claude/agents/unikit-architecture-sidecar.md" "claude must have subagent installed"

# Codex should NOT have subagents (supportsSubagents: false)
assert_not_exists "$MULTI_DIR/.codex/agents/unikit-architecture-sidecar.md" "codex must not have subagent files"

# Antigravity should NOT have subagents (supportsSubagents: false), even though one is listed
assert_not_exists "$MULTI_DIR/.agents/agents/unikit-architecture-sidecar.md" "antigravity must not have subagent files"

echo "  ✓ multi-agent update: all three agents get skills, per-agent status sections printed"

# ─────────────────────────────────────────────
# Test 13: update with no config - error path
# ─────────────────────────────────────────────
NOCONFIG_DIR="$TMPDIR/update-noconfig"
mkdir -p "$NOCONFIG_DIR"

NOCONFIG_OUTPUT="$TMPDIR/update-noconfig.log"
EXIT_CODE=0
(cd "$NOCONFIG_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NOCONFIG_OUTPUT" 2>&1) || EXIT_CODE=$?

if [[ "$EXIT_CODE" -eq 0 ]]; then
  echo "Assertion failed: update without .unikit.json should exit non-zero"
  exit 1
fi

assert_contains "$NOCONFIG_OUTPUT" "No .unikit.json found" "missing config error message expected"

echo "  ✓ no-config error path: non-zero exit + 'No .unikit.json found' message"

# ─────────────────────────────────────────────
# Test 14: engine switch triggers full reinstall
# ─────────────────────────────────────────────
ENGINE_DIR="$TMPDIR/update-engine"
mkdir -p "$ENGINE_DIR"

cat > "$ENGINE_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$ENGINE_DIR"

# Seed unity rule, run first update, then switch engine and verify only skills
# reinstall — rules are now engine-scoped via the registry, not via bundled
# per-engine directories. The sync pass will drop unity-specific rules if they
# no longer match the new engine's registry, but seeded local rules are kept.
seed_rule "$ENGINE_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"

# First run with unity engine to build managed state
ENGINE_FIRST="$TMPDIR/update-engine-first.log"
(cd "$ENGINE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ENGINE_FIRST" 2>&1)

# Switch engine to godot
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  c.engine = 'godot';
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$ENGINE_DIR/.unikit.json"

# Re-seed code-style from the godot engine snapshot so it survives the switch.
seed_rule "$ENGINE_DIR" godot core "$CORE_RULE_GODOT_CODE_STYLE"

ENGINE_OUTPUT="$TMPDIR/update-engine-switch.log"
(cd "$ENGINE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ENGINE_OUTPUT" 2>&1)

# Engine switch should trigger reinstall (source hash includes engine ID)
assert_contains "$ENGINE_OUTPUT" "Engine: godot" "engine must be reported as godot"
assert_contains "$ENGINE_OUTPUT" "changed: [1-9]" "engine switch must trigger at least 1 changed skill"

# ENGINE_RULES.md should reflect Godot (not Unity)
assert_exists "$ENGINE_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" "ENGINE_RULES.md must exist after engine switch"
if grep -q "Godot" "$ENGINE_DIR/.claude/skills/unikit/references/ENGINE_RULES.md"; then
  :  # expected
else
  echo "Assertion failed: ENGINE_RULES.md should contain 'Godot' after engine switch"
  exit 1
fi

# Godot core rule must be present after the seed + sync cycle.
assert_exists "$ENGINE_DIR/.unikit/memory/code/core/${CORE_RULE_GODOT_CODE_STYLE}.md" "godot core rule present after switch"

echo "  ✓ engine switch: unity->godot triggers reinstall, ENGINE_RULES shows Godot, core rule preserved"

# ─────────────────────────────────────────────
# Test 15: new skill in package - per-skill output
# ─────────────────────────────────────────────
NEWSKILL_DIR="$TMPDIR/update-newskill"
mkdir -p "$NEWSKILL_DIR"

# Config with only one skill installed - all other package skills should appear as "new in package"
cat > "$NEWSKILL_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$NEWSKILL_DIR"

NEWSKILL_OUTPUT="$TMPDIR/update-newskill.log"
(cd "$NEWSKILL_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NEWSKILL_OUTPUT" 2>&1)

assert_contains "$NEWSKILL_OUTPUT" "Skipped:" "Skipped section must be printed for new-in-package skills"
assert_contains "$NEWSKILL_OUTPUT" "new in package" "new-in-package reason text must appear"
assert_contains "$NEWSKILL_OUTPUT" "unikit-plan" "specific skill name (unikit-plan) must appear in skipped list"

echo "  ✓ new skill in package: per-skill name + 'new in package' reason in Skipped section"

# ─────────────────────────────────────────────
# Test 16: legacy declined field is silently dropped on load
# ─────────────────────────────────────────────
# The `declined` field was removed from UniKitConfig in the registry refactor.
# Existing .unikit.json files containing `declined` must still load without
# errors — the field is silently ignored by normalizeRulesInstallation and
# omitted from the saved output.
LEGACY_DIR="$TMPDIR/update-legacy-declined"
mkdir -p "$LEGACY_DIR"

cat > "$LEGACY_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } },
    "declined": ["FOO", "BAR"]
  }
}
EOF
inject_fake_registry "$LEGACY_DIR"

LEGACY_OUTPUT="$TMPDIR/update-legacy-declined.log"
LEGACY_EXIT=0
(cd "$LEGACY_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$LEGACY_OUTPUT" 2>&1) || LEGACY_EXIT=$?

if [[ "$LEGACY_EXIT" -ne 0 ]]; then
  echo "Assertion failed: legacy .unikit.json with 'declined' must not break update"
  cat "$LEGACY_OUTPUT"
  exit 1
fi

# After save, the declined field must be gone from the config.
LEGACY_HAS_DECLINED=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(c.rules && c.rules.declined !== undefined ? 'yes' : 'no');
" "$LEGACY_DIR/.unikit.json")

if [[ "$LEGACY_HAS_DECLINED" == "no" ]]; then
  echo "  ✓ legacy declined: field silently dropped on load, absent after save"
else
  echo "Assertion failed: legacy 'declined' field must be dropped after update"
  cat "$LEGACY_DIR/.unikit.json"
  exit 1
fi

# ─────────────────────────────────────────────
# Test 17: subagent removed from package
# ─────────────────────────────────────────────
SA_REMOVED_DIR="$TMPDIR/update-sa-removed"
mkdir -p "$SA_REMOVED_DIR"

cat > "$SA_REMOVED_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar", "unikit-nonexistent-sa"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SA_REMOVED_DIR"

SA_REMOVED_OUTPUT="$TMPDIR/update-sa-removed.log"
(cd "$SA_REMOVED_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_REMOVED_OUTPUT" 2>&1)

# Verify the nonexistent subagent was removed from config (no CLI output for subagent entries)
SA_STILL_HAS=$(node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const subs = c.agents[0].installedSubagents || [];
  console.log(subs.includes('unikit-nonexistent-sa') ? 'yes' : 'no');
" "$SA_REMOVED_DIR/.unikit.json")

if [[ "$SA_STILL_HAS" == "no" ]]; then
  :  # expected
else
  echo "Assertion failed: unikit-nonexistent-sa should be removed from installedSubagents"
  exit 1
fi

# Valid subagent should still be in the list
SA_HAS_VALID=$(node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const subs = c.agents[0].installedSubagents || [];
  console.log(subs.includes('unikit-architecture-sidecar') ? 'yes' : 'no');
" "$SA_REMOVED_DIR/.unikit.json")

if [[ "$SA_HAS_VALID" == "yes" ]]; then
  :  # expected
else
  echo "Assertion failed: unikit-architecture-sidecar should still be in installedSubagents"
  exit 1
fi

echo "  ✓ subagent removed from package: nonexistent subagent removed from config, valid retained"

# ─────────────────────────────────────────────
# Test 18: skill-context warning on changed skill
# ─────────────────────────────────────────────
SKILLCTX_DIR="$TMPDIR/update-skillctx"
mkdir -p "$SKILLCTX_DIR"

cat > "$SKILLCTX_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SKILLCTX_DIR"

# First run to build managed state
SKILLCTX_FIRST="$TMPDIR/update-skillctx-first.log"
(cd "$SKILLCTX_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SKILLCTX_FIRST" 2>&1)

# Create skill-context override for unikit
mkdir -p "$SKILLCTX_DIR/.unikit/skill-context/unikit"
echo "# Custom skill-context override" > "$SKILLCTX_DIR/.unikit/skill-context/unikit/SKILL.md"

# Tamper sourceHash to force a "changed" entry for unikit
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  c.agents[0].managedSkills['unikit'].sourceHash = 'fake-hash-ctx';
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$SKILLCTX_DIR/.unikit.json"

SKILLCTX_OUTPUT="$TMPDIR/update-skillctx.log"
(cd "$SKILLCTX_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SKILLCTX_OUTPUT" 2>&1)

assert_contains "$SKILLCTX_OUTPUT" "skill-context override may need review" "skill-context warning must be printed"
assert_contains "$SKILLCTX_OUTPUT" "unikit" "skill name must appear in skill-context warning"

echo "  ✓ skill-context warning: changed skill with skill-context triggers review warning"

# ─────────────────────────────────────────────
# Test 19: corrupted .unikit.json - error path
# ─────────────────────────────────────────────
CORRUPT_DIR="$TMPDIR/update-corrupt"
mkdir -p "$CORRUPT_DIR"

# Write invalid JSON
echo "{ this is not valid json !!!" > "$CORRUPT_DIR/.unikit.json"

CORRUPT_OUTPUT="$TMPDIR/update-corrupt.log"
EXIT_CODE=0
(cd "$CORRUPT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$CORRUPT_OUTPUT" 2>&1) || EXIT_CODE=$?

if [[ "$EXIT_CODE" -eq 0 ]]; then
  echo "Assertion failed: update with corrupted .unikit.json should exit non-zero"
  exit 1
fi

assert_contains "$CORRUPT_OUTPUT" "No .unikit.json found" "corrupted config must produce 'No .unikit.json found' error"

echo "  ✓ corrupted config: non-zero exit + error message"

# ─────────────────────────────────────────────
# Test 20: subagent source-hash-changed triggers reinstall
# ─────────────────────────────────────────────
SA_HASH_DIR="$TMPDIR/update-sa-hash"
mkdir -p "$SA_HASH_DIR"

cat > "$SA_HASH_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SA_HASH_DIR"

# First run to build managed state
SA_HASH_FIRST="$TMPDIR/update-sa-hash-first.log"
(cd "$SA_HASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_HASH_FIRST" 2>&1)
assert_exists "$SA_HASH_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be installed before hash test"

# Tamper managedSubagents sourceHash
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  c.agents[0].managedSubagents['unikit-architecture-sidecar'].sourceHash = 'fake-sa-hash-000';
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$SA_HASH_DIR/.unikit.json"

SA_HASH_OUTPUT="$TMPDIR/update-sa-hash-changed.log"
(cd "$SA_HASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_HASH_OUTPUT" 2>&1)

# Verify subagent file still exists (was reinstalled)
assert_exists "$SA_HASH_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be reinstalled after hash tamper"

# Verify managedSubagents hash was updated (no longer fake)
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const m = c.agents[0].managedSubagents || {};
  if (!m['unikit-architecture-sidecar']) { console.error('managedSubagents missing'); process.exit(1); }
  if (m['unikit-architecture-sidecar'].sourceHash === 'fake-sa-hash-000') {
    console.error('sourceHash was not updated after reinstall');
    process.exit(1);
  }
" "$SA_HASH_DIR/.unikit.json"

echo "  ✓ subagent source-hash-changed: tampered hash triggers reinstall"

# ─────────────────────────────────────────────
# Test 21: subagent missing-installed-artifact recovery
# ─────────────────────────────────────────────
SA_ARTIFACT_DIR="$TMPDIR/update-sa-artifact"
mkdir -p "$SA_ARTIFACT_DIR"

cat > "$SA_ARTIFACT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SA_ARTIFACT_DIR"

# First run to install subagent and build managed state
SA_ARTIFACT_FIRST="$TMPDIR/update-sa-artifact-first.log"
(cd "$SA_ARTIFACT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_ARTIFACT_FIRST" 2>&1)
assert_exists "$SA_ARTIFACT_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be installed before artifact test"

# Delete the subagent file to simulate missing artifact
rm "$SA_ARTIFACT_DIR/.claude/agents/unikit-architecture-sidecar.md"

SA_ARTIFACT_OUTPUT="$TMPDIR/update-sa-artifact-recovery.log"
(cd "$SA_ARTIFACT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SA_ARTIFACT_OUTPUT" 2>&1)

# Verify subagent file was restored
assert_exists "$SA_ARTIFACT_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be reinstalled after deletion"

echo "  ✓ subagent missing-installed-artifact: deleted subagent file recovered"

# ─────────────────────────────────────────────
# Test 22: zero agents in config
# ─────────────────────────────────────────────
ZERO_DIR="$TMPDIR/update-zero-agents"
mkdir -p "$ZERO_DIR"

cat > "$ZERO_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style", "design-principles"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$ZERO_DIR"

seed_rule "$ZERO_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
seed_rule "$ZERO_DIR" unity core "$CORE_RULE_UNITY_DESIGN_PRINCIPLES"
ZERO_OUTPUT="$TMPDIR/update-zero-agents.log"
EXIT_CODE=0
(cd "$ZERO_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ZERO_OUTPUT" 2>&1) || EXIT_CODE=$?

if [[ "$EXIT_CODE" -ne 0 ]]; then
  echo "Assertion failed: update with zero agents should exit 0 (got $EXIT_CODE)"
  cat "$ZERO_OUTPUT"
  exit 1
fi

# Seeded rules must survive the update (sync tags them source=local).
assert_exists "$ZERO_DIR/.unikit/memory/code/core/${CORE_RULE_UNITY_CODE_STYLE}.md" "core rule present with zero agents"
assert_exists "$ZERO_DIR/.unikit/memory/code/core/${CORE_RULE_UNITY_DESIGN_PRINCIPLES}.md" "second core rule present with zero agents"
assert_exists "$ZERO_DIR/.unikit/memory/code/RULES_INDEX.md" "RULES_INDEX.md must be generated with zero agents"

echo "  ✓ zero agents: no crash, seeded rules preserved"

# Test 23 removed: the "New rules available" notification was produced by the
# legacy updateRules() → RuleUpdateEntry flow. The new syncRulesState approach
# only reports updates for rules that are already in state (source=registry)
# or when --force promotes everything. New-rule discovery is now the job of
# `unikit-ai rules list` and the /unikit Step 9 registry lookup.

# ─────────────────────────────────────────────
# Test 24: extension missing manifest in update
# ─────────────────────────────────────────────
EXTMISSING_DIR="$TMPDIR/update-ext-missing"
mkdir -p "$EXTMISSING_DIR"

EXAMPLE_EXT_DIR="$ROOT_DIR/examples/extensions/unikit-ext-hello"

cat > "$EXTMISSING_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$EXTMISSING_DIR"

# Install base skills first
(cd "$EXTMISSING_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)

# Add extension via CLI
(cd "$EXTMISSING_DIR" && node "$ROOT_DIR/dist/cli/index.js" extension add "$EXAMPLE_EXT_DIR" > /dev/null 2>&1)

# Verify extension was installed
assert_exists "$EXTMISSING_DIR/.unikit/extensions/unikit-ext-hello/extension.json" \
  "extension manifest must exist before deletion test"

# Delete extension.json from storage to simulate corrupted extension
rm "$EXTMISSING_DIR/.unikit/extensions/unikit-ext-hello/extension.json"

# Run update - should not crash (loadInstalledManifest returns null -> skip)
EXTMISSING_OUTPUT="$TMPDIR/update-ext-missing.log"
EXIT_CODE=0
(cd "$EXTMISSING_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$EXTMISSING_OUTPUT" 2>&1) || EXIT_CODE=$?

if [[ "$EXIT_CODE" -ne 0 ]]; then
  echo "Assertion failed: update with missing extension manifest should not crash (got exit $EXIT_CODE)"
  cat "$EXTMISSING_OUTPUT"
  exit 1
fi

# Base skills should still be updated successfully
assert_exists "$EXTMISSING_DIR/.claude/skills/unikit/SKILL.md" "base skill must survive extension manifest deletion"

echo "  ✓ extension missing manifest: update completes without crash, base skills intact"

# ─────────────────────────────────────────────
# Test 25: engine switch with extensions
# ─────────────────────────────────────────────
ENGEXT_DIR="$TMPDIR/update-eng-ext"
mkdir -p "$ENGEXT_DIR"

cat > "$ENGEXT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$ENGEXT_DIR"

# Install base skills with unity engine
(cd "$ENGEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)

# Add extension
(cd "$ENGEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" extension add "$EXAMPLE_EXT_DIR" > /dev/null 2>&1)
assert_exists "$ENGEXT_DIR/.claude/skills/hello-world/SKILL.md" "extension skill must be installed before engine switch"

# Switch engine to godot
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  c.engine = 'godot';
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$ENGEXT_DIR/.unikit.json"

ENGEXT_OUTPUT="$TMPDIR/update-eng-ext.log"
(cd "$ENGEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ENGEXT_OUTPUT" 2>&1)

# Verify engine switched
assert_contains "$ENGEXT_OUTPUT" "Engine: godot" "engine must be reported as godot after switch"

# ENGINE_RULES.md should reflect Godot
assert_exists "$ENGEXT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" "ENGINE_RULES.md must exist after engine switch"
if grep -q "Godot" "$ENGEXT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md"; then
  :  # expected
else
  echo "Assertion failed: ENGINE_RULES.md should contain 'Godot' after engine switch with extensions"
  exit 1
fi

# Extension skill should still exist (reinstalled during update)
assert_exists "$ENGEXT_DIR/.claude/skills/hello-world/SKILL.md" "extension skill must survive engine switch"

echo "  ✓ engine switch + extensions: Godot engine applied, extension skill preserved"

# ─────────────────────────────────────────────
# Test 25b: extension injections do not look like local edits
#           (both forms, skill and subagent, add → update → remove)
# ─────────────────────────────────────────────
DRIFTEXT_DIR="$TMPDIR/update-ext-drift"
mkdir -p "$DRIFTEXT_DIR"

cat > "$DRIFTEXT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$DRIFTEXT_DIR"
(cd "$DRIFTEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)

DRIFT_SKILL="$DRIFTEXT_DIR/.claude/skills/unikit/SKILL.md"
DRIFT_AGENT="$DRIFTEXT_DIR/.claude/agents/unikit-architecture-sidecar.md"
SHA_DRIFT_SKILL_BEFORE=$(sha_of "$DRIFT_SKILL")
SHA_DRIFT_AGENT_BEFORE=$(sha_of "$DRIFT_AGENT")

DRIFT_EXT="$TMPDIR/unikit-ext-drift"
mkdir -p "$DRIFT_EXT/injections" "$DRIFT_EXT/references"
printf 'Tail line from extension.\n' > "$DRIFT_EXT/injections/tail.md"
printf 'Read {{ext_reference:notes.md}} when a spec is attached.\n' > "$DRIFT_EXT/injections/boot.md"
printf 'Notes for {{self_name}}.\n' > "$DRIFT_EXT/references/notes.md"
cat > "$DRIFT_EXT/extension.json" << 'EOF'
{ "name": "unikit-ext-drift", "version": "1.0.0",
  "injections": [
    { "target": "unikit", "targetType": "skill", "position": "append", "file": "./injections/tail.md" },
    { "id": "boot-line", "target": "unikit", "targetType": "skill", "point": "bootstrap",
      "file": "./injections/boot.md", "references": ["./references/notes.md"] },
    { "target": "unikit-architecture-sidecar", "targetType": "subagent", "position": "append", "file": "./injections/tail.md" }
  ] }
EOF

DRIFT_ADD_LOG="$TMPDIR/update-ext-drift-add.log"
(cd "$DRIFTEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" extension add "$DRIFT_EXT" > "$DRIFT_ADD_LOG" 2>&1)
assert_contains "$DRIFT_ADD_LOG" 'Injections: 3 of 3 applied' "25b: all three entries must be applied"

DRIFT_UPDATE_LOG="$TMPDIR/update-ext-drift-update.log"
(cd "$DRIFTEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DRIFT_UPDATE_LOG" 2>&1)
assert_not_contains "$DRIFT_UPDATE_LOG" 'Local modifications detected' "25b: update right after add must not report drift"
assert_contains "$DRIFT_UPDATE_LOG" 'changed: 0' "25b: update right after add must not reinstall anything"
DRIFT_SKILL_MARKERS=$({ grep -cF 'unikit-ext:unikit-ext-drift:' "$DRIFT_SKILL" || true; })
DRIFT_AGENT_MARKERS=$({ grep -cF 'unikit-ext:unikit-ext-drift:' "$DRIFT_AGENT" || true; })
if [[ "$DRIFT_SKILL_MARKERS" != "4" || "$DRIFT_AGENT_MARKERS" != "2" ]]; then
  echo "Assertion failed: 25b: the blocks must survive update (skill markers: $DRIFT_SKILL_MARKERS, expected 4; agent markers: $DRIFT_AGENT_MARKERS, expected 2)"
  cat "$DRIFT_UPDATE_LOG"
  exit 1
fi

DRIFT_REMOVE_LOG="$TMPDIR/update-ext-drift-remove.log"
(cd "$DRIFTEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" extension remove unikit-ext-drift > "$DRIFT_REMOVE_LOG" 2>&1)
assert_same_sha "$DRIFT_SKILL" "$SHA_DRIFT_SKILL_BEFORE" "25b: the skill must come back byte for byte after removal"
assert_same_sha "$DRIFT_AGENT" "$SHA_DRIFT_AGENT_BEFORE" "25b: the subagent must come back byte for byte after removal"
DRIFT_UPDATE2_LOG="$TMPDIR/update-ext-drift-update2.log"
(cd "$DRIFTEXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DRIFT_UPDATE2_LOG" 2>&1)
assert_not_contains "$DRIFT_UPDATE2_LOG" 'Local modifications detected' "25b: update after removal must not report drift"

echo "  ✓ extension injections: update right after add/remove reports no drift and removal is byte-exact"

# ─────────────────────────────────────────────
# Test 26: subagent force reinstall
# ─────────────────────────────────────────────
SAFRC_DIR="$TMPDIR/update-sa-force"
mkdir -p "$SAFRC_DIR"

cat > "$SAFRC_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SAFRC_DIR"

# Install base state with subagents
(cd "$SAFRC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)

assert_exists "$SAFRC_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent must be installed before force test"

# Tamper with subagent file (add marker to detect reinstall)
echo "<!-- tampered -->" >> "$SAFRC_DIR/.claude/agents/unikit-architecture-sidecar.md"

# Run update --force
SAFRC_OUTPUT="$TMPDIR/update-sa-force.log"
(cd "$SAFRC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update --force > "$SAFRC_OUTPUT" 2>&1)

# After force reinstall, tamper marker should be gone
if grep -q "<!-- tampered -->" "$SAFRC_DIR/.claude/agents/unikit-architecture-sidecar.md"; then
  echo "Assertion failed: subagent must be reinstalled after --force (tamper marker still present)"
  exit 1
fi

echo "  ✓ subagent force reinstall: --force overwrites tampered subagent file"

# ─────────────────────────────────────────────
# Test 27: subagent missing-managed-state triggers reinstall
# ─────────────────────────────────────────────
SAMMS_DIR="$TMPDIR/update-sa-mms"
mkdir -p "$SAMMS_DIR"

cat > "$SAMMS_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$SAMMS_DIR"

# Install base state to build managedSubagents
(cd "$SAMMS_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)

# Verify managedSubagents was created
SAMMS_HAS_MANAGED=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const agent = c.agents[0];
  console.log(agent.managedSubagents && Object.keys(agent.managedSubagents).length > 0 ? 'yes' : 'no');
" "$SAMMS_DIR/.unikit.json")

if [[ "$SAMMS_HAS_MANAGED" != "yes" ]]; then
  echo "Assertion failed: managedSubagents must exist after first update"
  exit 1
fi

# Delete managedSubagents from config and tamper the subagent file
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  delete c.agents[0].managedSubagents;
  fs.writeFileSync(process.argv[1], JSON.stringify(c, null, 2));
" "$SAMMS_DIR/.unikit.json"

echo "<!-- tampered-mms -->" >> "$SAMMS_DIR/.claude/agents/unikit-architecture-sidecar.md"

# Run update - missing managed state should trigger reinstall
SAMMS_OUTPUT="$TMPDIR/update-sa-mms.log"
(cd "$SAMMS_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$SAMMS_OUTPUT" 2>&1)

# After reinstall, tamper marker should be gone
if grep -q "<!-- tampered-mms -->" "$SAMMS_DIR/.claude/agents/unikit-architecture-sidecar.md"; then
  echo "Assertion failed: subagent must be reinstalled when managedSubagents is missing"
  exit 1
fi

# managedSubagents should be rebuilt
SAMMS_RESTORED=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const agent = c.agents[0];
  console.log(agent.managedSubagents && Object.keys(agent.managedSubagents).length > 0 ? 'yes' : 'no');
" "$SAMMS_DIR/.unikit.json")

if [[ "$SAMMS_RESTORED" != "yes" ]]; then
  echo "Assertion failed: managedSubagents must be restored after update"
  exit 1
fi

echo "  ✓ subagent missing-managed-state: reinstalled and state restored"

# Test 28 removed: the `declined` field was removed from UniKitConfig in the
# registry refactor. The legacy migration path is covered by the "legacy
# declined field silently dropped" test (Test 16 in this file).

# ─────────────────────────────────────────────
# Test 29: dev-principles.md is refreshed on every update (not hash-tracked)
# ─────────────────────────────────────────────
DEVPRIN_DIR="$TMPDIR/update-test-dev-principles"
mkdir -p "$DEVPRIN_DIR"
cat > "$DEVPRIN_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$DEVPRIN_DIR"

DEVPRIN_OUT1="$TMPDIR/update-dev-principles-1.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT1" 2>&1)
PRINCIPLES="$DEVPRIN_DIR/.unikit/system/dev-principles.md"
assert_exists "$PRINCIPLES" "dev-principles.md must be installed on first update"

echo "TAMPERED_BY_TEST" >> "$PRINCIPLES"

DEVPRIN_OUT2="$TMPDIR/update-dev-principles-2.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT2" 2>&1)

if grep -q "TAMPERED_BY_TEST" "$PRINCIPLES"; then
    echo "Assertion failed: update did NOT refresh dev-principles.md from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ dev-principles.md: update refreshes from data/ (tamper marker removed)"

# ─────────────────────────────────────────────
# Test 30: gd-principles core + 6 shards are system assets — installed on update and
# flat-rewritten every time (not hash-tracked), same contract as dev-principles. After
# the shard split they land under .unikit/system/gamedesign/. Reuses the DEVPRIN_DIR
# project that already ran `update` above. Also guards the orphan-delete of the
# pre-split flat path (installGamedesignSystemAssets removes it on every update).
# ─────────────────────────────────────────────
GD_SYS_DIR="$DEVPRIN_DIR/.unikit/system/gamedesign"
GD_PRINCIPLES="$GD_SYS_DIR/gd-principles.md"
assert_exists "$GD_PRINCIPLES" "gd-principles.md (core) must be installed on update (system asset, under gamedesign/)"
for shard in gd-authoring gd-lifecycle gd-flow-axis gd-content-axis gd-provenance gd-critique; do
    assert_exists "$GD_SYS_DIR/$shard.md" "$shard.md shard must be installed on update (under gamedesign/)"
done

# Per-shard tamper-refresh (mirror of Test 30c): tamper the core + every shard, run ONE
# update, and confirm every flat-rewrite cleared its marker.
echo "GD_TAMPERED_BY_TEST" >> "$GD_PRINCIPLES"
for shard in gd-authoring gd-lifecycle gd-flow-axis gd-content-axis gd-provenance gd-critique; do
    echo "GD_TAMPERED_BY_TEST" >> "$GD_SYS_DIR/$shard.md"
done
# Plant a stale pre-split flat core to prove update orphan-deletes it.
GD_FLAT_ORPHAN="$DEVPRIN_DIR/.unikit/system/gd-principles.md"
echo "STALE_FLAT_ORPHAN" > "$GD_FLAT_ORPHAN"

DEVPRIN_OUT3="$TMPDIR/update-gd-principles-3.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT3" 2>&1)

GD_TAMPER_LEFT=""
grep -q "GD_TAMPERED_BY_TEST" "$GD_PRINCIPLES" && GD_TAMPER_LEFT+=" gd-principles.md"
for shard in gd-authoring gd-lifecycle gd-flow-axis gd-content-axis gd-provenance gd-critique; do
    grep -q "GD_TAMPERED_BY_TEST" "$GD_SYS_DIR/$shard.md" && GD_TAMPER_LEFT+=" $shard.md"
done
if [[ -n "$GD_TAMPER_LEFT" ]]; then
    echo "Assertion failed: update did NOT refresh gd-principles core/shard(s) from data/ (tamper marker present in:$GD_TAMPER_LEFT)"
    exit 1
fi
echo "  ✓ gd-principles core + 6 shards: update refreshes from data/ (tamper markers removed)"

# Orphan-delete: the pre-split flat path must be gone after update.
assert_not_exists "$GD_FLAT_ORPHAN" \
    "update orphan-deletes the pre-split flat .unikit/system/gd-principles.md (core moved under gamedesign/)"
echo "  ✓ gd-principles orphan-delete: stale flat .unikit/system/gd-principles.md removed on update"

# ─────────────────────────────────────────────
# Test 30b: gate-result-contract.md is delivered on update — the ONLY mechanical guard
# for the update.ts wiring of installGateResultContract (Task 1.2). DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer
# (knip/lint can't catch a missing update.ts call — the function stays called from init.ts;
# test-install.sh's own projects are also set up via `update`, not `init` — see run_update
# there — so the init.ts call site is reached by no smoke test at all; SA-1 in
# scripts/test-skills.sh is its only guard). Tamper-refresh confirms it is flat-rewritten too.
# ─────────────────────────────────────────────
GATE_CONTRACT="$DEVPRIN_DIR/.unikit/system/gate-result-contract.md"
assert_exists "$GATE_CONTRACT" "gate-result-contract.md must be installed on update (system asset, update.ts wiring)"

echo "GR_TAMPERED_BY_TEST" >> "$GATE_CONTRACT"

DEVPRIN_OUT4="$TMPDIR/update-gate-result-4.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT4" 2>&1)

if grep -q "GR_TAMPERED_BY_TEST" "$GATE_CONTRACT"; then
    echo "Assertion failed: update did NOT refresh gate-result-contract.md from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ gate-result-contract.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30c: design-read.md is delivered on update — the mechanical guard for the
# update.ts wiring of installGamedesignSystemAssets. It lands under .unikit/system/gamedesign/
# (the shared-contract subdir, alongside the gd-principles core + shards), a flat copy (no
# engine vars), not hash-tracked. DEVPRIN_DIR ran `update` with no prior `init`, so the file
# existing proves update.ts calls the installer. Tamper-refresh confirms it is flat-rewritten
# too (mirror of Test 30b).
# ─────────────────────────────────────────────
DESIGN_READ="$DEVPRIN_DIR/.unikit/system/gamedesign/design-read.md"
assert_exists "$DESIGN_READ" "design-read.md must be installed on update (system asset, update.ts wiring)"

echo "DR_TAMPERED_BY_TEST" >> "$DESIGN_READ"

DEVPRIN_OUT5="$TMPDIR/update-design-read-5.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT5" 2>&1)

if grep -q "DR_TAMPERED_BY_TEST" "$DESIGN_READ"; then
    echo "Assertion failed: update did NOT refresh design-read.md from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ design-read.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30d: genre profiles refresh on update — the ONLY mechanical guard for the
# update.ts wiring of installGenreProfiles. Genres are SELECTIVE (a bare project
# delivers none), so we first seed config.genres.installed=[tycoon] and run update
# (delivery), then tamper the delivered file and run update again (refresh). The
# file existing + the tamper marker gone proves update.ts calls installGenreProfiles
# AND refreshes installed profiles — the static grep in test-genres.sh cannot prove
# the live update.ts call. DEVPRIN_DIR reused.
# ─────────────────────────────────────────────
DEVPRIN_CONFIG="$DEVPRIN_DIR/.unikit.json"
CONFIG="$DEVPRIN_CONFIG" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.genres = { installed: [{ id: 'tycoon', version: 1 }] };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
DEVPRIN_OUT6="$TMPDIR/update-genres-6.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT6" 2>&1)
GENRE_PROFILE="$DEVPRIN_DIR/.unikit/system/gamedesign/genres/tycoon.json"
assert_exists "$GENRE_PROFILE" "installed genre profile tycoon.json must be delivered on update (update.ts wiring)"

echo "GEN_TAMPERED_BY_TEST" >> "$GENRE_PROFILE"

DEVPRIN_OUT7="$TMPDIR/update-genres-7.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT7" 2>&1)

if grep -q "GEN_TAMPERED_BY_TEST" "$GENRE_PROFILE"; then
    echo "Assertion failed: update did NOT refresh installed genre profile from data/ (tamper marker still present)"
    exit 1
fi
echo "  ✓ genre profiles: update delivers + refreshes installed profiles from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30e: engine-bridge assets on update — the ONLY mechanical guard on the update.ts
# wiring. Four legs, because the same call has four branches and only one of them is
# about writing files:
#   Leg 1 — a pre-cutover shard profile on disk is SWEPT (the migration path). System
#           assets have NO migration chain, so this orphan-delete is the only thing that
#           will ever remove the three shards a pre-cutover project still carries.
#   Leg 2 — the selected bridge's rules tree is DELIVERED, stamped (the fresh path).
#   Leg 3 — a hand-edited copy is REFRESHED, and a file the tree does not contain is
#           removed (tamper-refresh + recursive orphan-delete).
#   Leg 4 — the 2.x folder engine-mcp/, with a stamp of the old kind, is removed whole.
# ─────────────────────────────────────────────
CONFIG="$DEVPRIN_CONFIG" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    delete c.engineMcpKey;
    c.mcp = { servers: {} };
    c.engineBridges = { selected: { 'unity-biome-mcp': 'unity-biome-mcp' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
MCP_LEGACY_DIR="$DEVPRIN_DIR/.unikit/system/engine-mcp"
MCP_SHARD_DIR="$DEVPRIN_DIR/.unikit/system/engine-bridges/unity-biome-mcp"

# Leg 1 — the UPGRADE path. Every project installed before the cutover carries the three
# shards on disk, in the old folder engine-mcp/, and the sweep inside installEngineBridges
# is the only thing that will ever remove them: system assets have no migration chain.
# Since 3.0.0 the folder is removed whole, whatever it holds. The tree of the bridge is
# seeded with the same marker under a name the new tree reuses (`verification.md`): a
# sweep that only removed files would leave a pre-cutover body in place under it.
mkdir -p "$MCP_LEGACY_DIR" "$MCP_SHARD_DIR"
for shard in capabilities scene-authoring verification; do
    echo "STALE_PRE_CUTOVER_PROFILE" > "$MCP_LEGACY_DIR/$shard.md"
done
echo "STALE_PRE_CUTOVER_PROFILE" > "$MCP_SHARD_DIR/verification.md"

MCP_SHARD_OUT1="$TMPDIR/update-mcp-shards-1.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCP_SHARD_OUT1" 2>&1)

for shard in capabilities scene-authoring verification; do
    assert_not_exists "$MCP_LEGACY_DIR/$shard.md" \
        "update sweeps the pre-cutover engine-mcp $shard.md (no stale profile survives)"
done
assert_not_exists "$MCP_LEGACY_DIR" "update removes the 2.x engine-mcp folder altogether"
assert_not_contains "$MCP_SHARD_DIR/verification.md" 'STALE_PRE_CUTOVER_PROFILE' \
    "a stale file whose name the rules tree reuses is overwritten, not left in place"
echo "  ✓ engine-bridges: a pre-cutover profile is swept / overwritten on update (update.ts wiring)"

# The same update that swept the shards delivered the tree in their place — one call,
# both branches, which is why Leg 1 does not need its own re-run.
assert_exists "$MCP_SHARD_DIR/INDEX.md" \
    "update delivers the selected bridge's rules tree in place of the swept shards"
assert_contains "$MCP_SHARD_DIR/INDEX.md" '^\| bridge \| unity-biome-mcp \|$' \
    "the delivered tree is stamped with the bridge it came from"

# Leg 2 — the FRESH path. Nothing on disk, a populated selection: the tree is created.
rm -rf "$DEVPRIN_DIR/.unikit/system/engine-bridges"
MCP_SHARD_OUT2="$TMPDIR/update-mcp-shards-2.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCP_SHARD_OUT2" 2>&1)

assert_exists "$MCP_SHARD_DIR/INDEX.md" \
    "selecting an engine bridge delivers its rules tree on a clean project"
assert_exists "$MCP_SHARD_DIR/verification.md" \
    "the whole tree is delivered, not just its entry point"
assert_exists "$DEVPRIN_DIR/.unikit/system/engine-bridges/BRIDGES.md" \
    "BRIDGES.md is delivered with the tree"
echo "  ✓ engine-bridges: the selected bridge's rules tree is delivered on update"

# Leg 3 — TAMPER-REFRESH + recursive orphan-delete. System assets are not hash-tracked,
# so a hand-edited copy must be overwritten on the next update rather than kept; and the
# sweep must reach a nested path, since the tree is free to grow subdirectories and a
# `*.md`-only loop would leave a stale one behind forever.
echo "HAND_EDITED" > "$MCP_SHARD_DIR/INDEX.md"
mkdir -p "$MCP_SHARD_DIR/stale-subdir"
echo "LEFTOVER" > "$MCP_SHARD_DIR/stale-subdir/orphan.txt"

MCP_SHARD_OUT3="$TMPDIR/update-mcp-shards-3.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCP_SHARD_OUT3" 2>&1)

assert_not_contains "$MCP_SHARD_DIR/INDEX.md" 'HAND_EDITED' \
    "a hand-edited rules file is rewritten on update (system assets are not hash-tracked)"
assert_not_exists "$MCP_SHARD_DIR/stale-subdir/orphan.txt" \
    "orphan-delete reaches a nested non-markdown file (recursive, not *.md-only)"
echo "  ✓ engine-bridges: tamper-refresh restores the tree and sweeps a nested orphan"

# Leg 4 — the 2.x folder with a stamp of the old kind (`server:`), as a project upgraded
# in place would still have it. It is not a tree of this release and nothing reads it.
mkdir -p "$MCP_LEGACY_DIR"
printf 'server: unity-biome-mcp\n\n# Tree\n' > "$MCP_LEGACY_DIR/INDEX.md"
echo "OLD" > "$MCP_LEGACY_DIR/capabilities.md"
MCP_SHARD_OUT4="$TMPDIR/update-mcp-shards-4.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCP_SHARD_OUT4" 2>&1)
assert_not_exists "$MCP_LEGACY_DIR" "a 2.x engine-mcp folder with an old-kind stamp is removed whole on update"
assert_exists "$MCP_SHARD_DIR/INDEX.md" "...and the tree of the bridge is still there"
echo "  ✓ engine-bridges: the 2.x engine-mcp folder is removed whole"

# ─────────────────────────────────────────────
# Test 30f: the MCP selection is part of the skill source hash
# ─────────────────────────────────────────────
# MCP tool injection is ADDITIVE (mcp.ts has no removal branch) and the managed-state
# snapshot is taken AFTER injection, so installedHash always matches itself and the
# drift check can never fire. Without the MCP component in the source hash, swapping
# the selected server reinstalls nothing and the old mcp__* ids linger forever as the
# union of every selection the project ever had.
#
# Scenario: install with coplay -> swap the config to biome -> update WITHOUT --force.
# The frontmatter must lose the coplay-only ids and gain the biome-only ones.
# The stale-reference leg proves the clean-replace: removeSkillsByName now runs on ANY
# reinstall decision, not only under --force, so an orphaned reference file is swept.
#
# NOTE on coverage: Test 2 above (second update -> `changed: 0`) is the guard against
# the formulas in buildManagedSkillsState and updateSkills diverging — a mismatch would
# reinstall everything on every run and Test 2 would fail immediately. It covers the
# SKILL half only; subagents print no counters (update.ts renders a `Skills status`
# block and an unconditional `Subagents updated` line), so the subagent side has no
# observable signal. Accepted: both formulas are edited together in one place.

MCPHASH_DIR="$TMPDIR/update-mcp-source-hash"
mkdir -p "$MCPHASH_DIR"
cat > "$MCPHASH_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "coplay-unity-mcp": "UnityMCP" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$MCPHASH_DIR"

MCPHASH_OUT1="$TMPDIR/update-mcp-hash-1.log"
(cd "$MCPHASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCPHASH_OUT1" 2>&1)

MCPHASH_SKILL="$MCPHASH_DIR/.claude/skills/unikit-implement/SKILL.md"
assert_exists "$MCPHASH_SKILL" "unikit-implement must be installed for the MCP source-hash test"
assert_contains "$MCPHASH_SKILL" 'mcp__UnityMCP__\*' \
    "coplay wildcard grant injected on the first update"

# Plant an orphan reference file: the package does not ship it, so a clean replace
# must remove it. Under the old `force &&` guard it would survive forever.
MCPHASH_STALE="$MCPHASH_DIR/.claude/skills/unikit-implement/references/stale.md"
mkdir -p "$(dirname "$MCPHASH_STALE")"
echo "STALE_REFERENCE" > "$MCPHASH_STALE"

# Swap the selection. Nothing else changes — no --force.
MCPHASH_CONFIG="$MCPHASH_DIR/.unikit.json"
CONFIG="$MCPHASH_CONFIG" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: { 'unity-biome-mcp': 'unity-biome-mcp' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
MCPHASH_OUT2="$TMPDIR/update-mcp-hash-2.log"
(cd "$MCPHASH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$MCPHASH_OUT2" 2>&1)

# The negative probe is the bare prefix, NOT the escaped-wildcard form of the positive
# assert above: after the swap NOTHING from this family may survive, and `mcp__UnityMCP__`
# is coplay-exclusive because biome's code is `unity-biome-mcp`. Strictly sharper than the
# single name it replaces — that one caught one id, this one catches any.
if grep -q 'mcp__UnityMCP__' "$MCPHASH_SKILL"; then
    echo "Assertion failed: swapping the MCP selection did NOT drop coplay's grants"
    echo "  (the MCP selection is missing from the skill source hash)"
    exit 1
fi
# Biome grants executors a wildcard, so the biome-side probe is the wildcard entry
# itself — there is no biome-only NAME left to look for. It is a strictly sharper
# probe than the name it replaces: `mcp__unity-biome-mcp__*` can only come from the biome
# entry, and the assertion above already proved coplay's names are gone.
assert_contains "$MCPHASH_SKILL" 'mcp__unity-biome-mcp__\*' \
    "biome wildcard grant injected after the selection swap (no --force)"
assert_not_exists "$MCPHASH_STALE" \
    "clean replace on any reinstall sweeps an orphaned reference file (not only under --force)"

echo "  ✓ MCP selection in source hash: swap reinstalls, dead tool ids dropped, orphan references swept"

# ─────────────────────────────────────────────
# Test 30g: switching the ENGINE drops the grants of the old engine's MCP server
# ─────────────────────────────────────────────
# Phase 0, measurement 0.2 (plan task 2). Sibling of Test 30f, different path:
# 30f swaps one Unity server for another (`engine` unchanged); here the ENGINE
# itself changes and the MCP selection empties out. This is the last place a dead
# grant is still possible through the RE-INSTALL path: `injectMcpRules` now syncs
# rather than appends, but a deselected server contributes no entry for this skill at
# all, so its sync never runs and only a source-hash reinstall can clear the ids.
# Test 30h covers the other half — the server stays selected and its grants narrow.
#
# Expectation (verified, not reasoned about): `hashing.ts` folds BOTH `engine:<id>`
# and the MCP component into the source hash, so unity+biome -> godot+none must
# reinstall every skill and take the stale ids with it.
#
# Verdict is mirrored into
# .ai-factory/mcp-features/studies/2026-08-18-mcp-rules-architecture/PHASE-0-measurements.md
# On failure this prints the SURVIVING frontmatter entries, not just the file name —
# a bare "assertion failed" gives nothing to confirm the verdict with.

ENGSWITCH_DIR="$TMPDIR/update-engine-switch-grants"
mkdir -p "$ENGSWITCH_DIR"
cat > "$ENGSWITCH_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-biome-mcp": "UnityMCP" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$ENGSWITCH_DIR"

ENGSWITCH_OUT1="$TMPDIR/update-engine-switch-1.log"
(cd "$ENGSWITCH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ENGSWITCH_OUT1" 2>&1)

ENGSWITCH_SKILL="$ENGSWITCH_DIR/.claude/skills/unikit-implement/SKILL.md"
assert_exists "$ENGSWITCH_SKILL" "unikit-implement must be installed for the engine-switch grant test"
assert_contains "$ENGSWITCH_SKILL" 'mcp__unity-biome-mcp__' \
    "unity+biome install injects mcp__unity-biome-mcp__ grants into unikit-implement frontmatter"

# Switch the engine and deselect every server. Nothing else changes — no --force.
ENGSWITCH_CONFIG="$ENGSWITCH_DIR/.unikit.json"
CONFIG="$ENGSWITCH_CONFIG" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engine = 'godot';
    c.mcp = { servers: {} };
    c.engineBridges = { selected: {} };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
ENGSWITCH_OUT2="$TMPDIR/update-engine-switch-2.log"
(cd "$ENGSWITCH_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$ENGSWITCH_OUT2" 2>&1)

# The skill must still be there — a grant that vanished because the whole skill
# vanished proves nothing about grant cleanup.
assert_exists "$ENGSWITCH_SKILL" "unikit-implement is still installed after the engine switch"

if grep -q 'mcp__unity-biome-mcp__' "$ENGSWITCH_SKILL"; then
    echo "Assertion failed: switching the engine did NOT drop the old server's mcp__unity-biome-mcp__ grants"
    echo "  (a deselected server runs no sync of its own, so only a reinstall can clear them —"
    echo "   the engine is missing from the skill source hash, or the reinstall did not fire)"
    echo "  File: $ENGSWITCH_SKILL"
    echo "--- surviving frontmatter entries ---"
    grep -n 'mcp__unity-biome-mcp__' "$ENGSWITCH_SKILL" | head -10
    echo "-------------------------------------"
    exit 1
fi

echo "  ✓ engine switch: unity+biome -> godot+none reinstalls skills and clears stale mcp__unity-biome-mcp__ grants (0.2 CONFIRMED)"

# ─────────────────────────────────────────────
# Test 30h: narrowing a server's grants clears the dead names it left behind
# ─────────────────────────────────────────────
# The real upgrade path for every existing user, and the one neither 30f nor 30g
# reaches: the engine does not change, the selected servers do not change — only the
# grant list INSIDE the server's own JSON does.
#
# `selectionHashComponent` hashes `mcp:<sorted pairs>|bridges:<sorted pairs>`, i.e. the INPUT of
# the injection, not its output. Both are identical here, so no artifact's source hash
# moves and `skipUnchanged` keeps the installed copy. The named grants therefore
# survive on disk unless `injectMcpRules` removes them itself.
#
# The subject is a SUBAGENT on purpose: the pipeline skills get their sources rewritten
# elsewhere in this branch (which shifts their hash and hides the defect), while
# `unikit-implement-coordinator` is not touched by any of that work. Its hash never
# moves, so it is the artifact where a missing removal branch stays visible.
#
# It runs against a FIXTURE catalog, not the shipped one: the test has to doctor a
# server's JSON in place, and doing that to `mcp/` edits the working tree of the repo
# under test. Boundary D8 — the STRUCTURE of the shipped catalog stays the object of
# Part 5 / 5b / 7e3, which read `mcp/` directly; installer BEHAVIOUR is checked only on
# fixtures. Not one assertion below changed in the move; only whose file gets doctored.

use_fake_mcp_catalog two-unity-servers

NARROW_DIR="$TMPDIR/update-narrowed-grants"
mkdir -p "$NARROW_DIR"
cat > "$NARROW_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "fixture-treed-mcp": "FixtureTreed" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement"],
      "installedSubagents": ["unikit-implement-coordinator"]
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$NARROW_DIR"

# Stand in the shoes of a project installed BEFORE the cutover: same key, same file id,
# a named grant list. Only `allowed-tools` differs from what the fixture carries today.
#
# The fixture ships `agents['unikit-implement-coordinator'] = ["*"]` and the doctoring
# below NARROWS it to two names. Both halves are load-bearing and the widened one is the
# easy one to lose: the restore step re-runs `update` against the fixture as shipped, and
# if the recipient were absent there rather than wildcarded, run 2 would inject nothing,
# the removal branch would never be exercised, and the dead names would survive a test
# that reads as if it had proved they do not.
#
# The doctored file is a COPY of the fixture catalog under $TMPDIR, selected through
# UNIKIT_MCP_DIR and UNIKIT_BRIDGES_DIR: the suites run in parallel (test-skills.sh), and a
# git-tracked fixture edited in place is visible to the install suite that reads the same catalog.
NARROW_CATALOG="$TMPDIR/mcp-two-unity-servers"
cp -r "$ROOT_DIR/scripts/test-fixtures/mcp/two-unity-servers" "$NARROW_CATALOG"
export UNIKIT_MCP_DIR="$(normalize_path_for_json "$NARROW_CATALOG/mcp")"
export UNIKIT_BRIDGES_DIR="$(normalize_path_for_json "$NARROW_CATALOG/engine-bridges")"
FIXTURE_JSON="$UNIKIT_BRIDGES_DIR/unity/fixture-treed-mcp.json"
FIXTURE_JSON_BACKUP="$TMPDIR/fixture-treed-mcp.json.orig"
cp "$FIXTURE_JSON" "$FIXTURE_JSON_BACKUP"

FIXTURE_JSON="$FIXTURE_JSON" FIXTURE_SRC="$FIXTURE_JSON_BACKUP" node -e "
    const fs=require('fs');
    const m=JSON.parse(fs.readFileSync(process.env.FIXTURE_SRC,'utf8'));
    m['allowed-tools'].agents = { 'unikit-implement-coordinator': ['scene_change_plan','get_console'] };
    fs.writeFileSync(process.env.FIXTURE_JSON, JSON.stringify(m,null,2));
"

NARROW_OUT1="$TMPDIR/update-narrowed-1.log"
(cd "$NARROW_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NARROW_OUT1" 2>&1)

NARROW_AGENT="$NARROW_DIR/.claude/agents/unikit-implement-coordinator.md"
assert_exists "$NARROW_AGENT" "unikit-implement-coordinator must be installed for the narrowed-grants test"
assert_contains "$NARROW_AGENT" 'mcp__FixtureTreed__scene_change_plan' \
    "the pre-cutover named grant is injected on the first update"

# Restore the fixture config: same engine, same selection, wildcard grants.
cp "$FIXTURE_JSON_BACKUP" "$FIXTURE_JSON"

NARROW_OUT2="$TMPDIR/update-narrowed-2.log"
(cd "$NARROW_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NARROW_OUT2" 2>&1)

if grep -q 'mcp__FixtureTreed__scene_change_plan' "$NARROW_AGENT"; then
    echo "Assertion failed: narrowing the grants did NOT drop the dead name from the frontmatter"
    echo "  (injectMcpRules appended instead of syncing: nothing reinstalls this subagent,"
    echo "   so its own removal branch is the only thing that can clear the entry)"
    echo "  File: $NARROW_AGENT"
    echo "--- surviving frontmatter entries ---"
    grep -n 'mcp__FixtureTreed__' "$NARROW_AGENT" | head -10
    echo "-------------------------------------"
    exit 1
fi
assert_contains "$NARROW_AGENT" 'mcp__FixtureTreed__\*' \
    "the wildcard grant replaces the names it superseded"
assert_contains "$NARROW_AGENT" '^  - Read$' \
    "hand-authored (non-mcp__) entries survive the sync untouched"

# The fixture is pristine again (restored above), so release the trap's claim on it.
FIXTURE_JSON_BACKUP=""
unuse_fake_mcp_catalog
echo "  ✓ narrowed grants: dead mcp__ names removed without a reinstall, hand-authored entries kept"

# ─────────────────────────────────────────────
# Test 30i: the findings log follows the bridge it belongs to
# ─────────────────────────────────────────────
# `.unikit/bridge-notes/<bridge>.md` records what one bridge was caught doing.
# Carried across a switch it would be worse than lost — it would read as evidence
# about a bridge that never produced it. So the installer parks the log of a bridge
# that left the selection in `archive/<bridge>.md` and restores it when the bridge
# comes back: the difference of the two SETS, bridge by bridge.
#
# Module-level rather than CLI-level, and the reason is a contract, not convenience:
# the swap's call from `init` takes its previous set from the config it is about to
# overwrite, which no smoke test can drive (the wizard is interactive). Same precedent
# as the TomlMcpWriter and `sortMcpChoices` checks: exercise the unit through node.
# The `update` path is Test 30j.
#
# Covered: park under the OUTGOING id, restore the incoming bridge's own file, never
# overwrite a taken archive slot, idempotence, a set of several bridges changing in part,
# the fallback when there is no record of the previous set (only known ids are touched),
# and the warning for a bridge whose notes are both active and archived.

NOTES_SWAP_TMP=$(mktemp -d)
NOTES_SWAP_ERR="$TMPDIR/update-notes-swap.err"
NOTES_SWAP_RESULT=$(cd "$ROOT_DIR" && NOTES_ROOT="$NOTES_SWAP_TMP" node --input-type=module -e "
  import fs from 'fs';
  import path from 'path';
  import { swapBridgeNotes } from './dist/core/installer/bridge-notes.js';

  const root = process.env.NOTES_ROOT;
  const notesDir = path.join(root, '.unikit', 'bridge-notes');
  const archiveDir = path.join(notesDir, 'archive');
  fs.mkdirSync(notesDir, { recursive: true });
  const active = id => path.join(notesDir, id + '.md');
  const archive = (id, n) => path.join(archiveDir, n ? id + '.' + n + '.md' : id + '.md');
  const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
  const known = new Set(['unity-biome-mcp', 'fennara-godot-mcp', 'a', 'b', 'c']);
  const why = [];
  const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null);

  // park: biome -> fennara
  put(active('unity-biome-mcp'), 'BIOME_FINDING');
  await swapBridgeNotes(root, ['unity-biome-mcp'], ['fennara-godot-mcp'], known);
  if (fs.existsSync(active('unity-biome-mcp'))) why.push('active-survived-the-switch');
  if (read(archive('unity-biome-mcp')) !== 'BIOME_FINDING') why.push('parked-under-wrong-id-or-rewritten');

  // restore: fennara -> biome, with fennara's own notes parked in turn
  put(active('fennara-godot-mcp'), 'FENNARA_FINDING');
  await swapBridgeNotes(root, ['fennara-godot-mcp'], ['unity-biome-mcp'], known);
  if (read(active('unity-biome-mcp')) !== 'BIOME_FINDING') why.push('restore-did-not-return-the-bridges-own-notes');
  if (read(archive('fennara-godot-mcp')) !== 'FENNARA_FINDING') why.push('outgoing-notes-not-parked-on-restore');
  if (fs.existsSync(archive('unity-biome-mcp'))) why.push('archive-left-beside-the-restored-active');

  // a taken archive slot is never overwritten — it is evidence of an interrupted run
  put(archive('unity-biome-mcp'), 'ORPHAN_FROM_A_BROKEN_RUN');
  put(active('unity-biome-mcp'), 'SECOND_BIOME_FINDING');
  await swapBridgeNotes(root, ['unity-biome-mcp'], ['fennara-godot-mcp'], known);
  if (read(archive('unity-biome-mcp')) !== 'ORPHAN_FROM_A_BROKEN_RUN') why.push('taken-archive-slot-overwritten');
  if (read(archive('unity-biome-mcp', 1)) !== 'SECOND_BIOME_FINDING') why.push('collision-not-indexed');

  // idempotence: the same set in and out touches nothing
  const snapshot = () => [notesDir, archiveDir].flatMap(d => fs.readdirSync(d).map(n => d + '/' + n)).sort().join('|');
  const before = snapshot();
  await swapBridgeNotes(root, ['fennara-godot-mcp'], ['fennara-godot-mcp'], known);
  if (snapshot() !== before) why.push('no-op-branch-touched-the-disk');

  // a set in part: (a, b) -> (b, c): b stays, a is parked, c comes back from the archive
  put(active('a'), 'A_FINDING'); put(active('b'), 'B_FINDING'); put(archive('c'), 'C_FINDING');
  await swapBridgeNotes(root, ['a', 'b'], ['b', 'c'], known);
  if (read(active('b')) !== 'B_FINDING') why.push('kept-bridge-was-touched');
  if (fs.existsSync(active('a')) || read(archive('a')) !== 'A_FINDING') why.push('dropped-bridge-not-parked');
  if (read(active('c')) !== 'C_FINDING' || fs.existsSync(archive('c'))) why.push('returning-bridge-not-restored');

  // no record of the previous set: only the notes of KNOWN bridges are read as the previous set
  put(active('a'), 'A_AGAIN'); put(path.join(notesDir, 'zz-mine.md'), 'USER_OWN_FILE');
  await swapBridgeNotes(root, null, ['b'], known);
  if (fs.existsSync(active('a'))) why.push('fallback-left-a-known-bridge-active');
  if (read(path.join(notesDir, 'zz-mine.md')) !== 'USER_OWN_FILE') why.push('fallback-touched-a-file-that-is-not-a-bridge');

  // active AND archived: left as they are, and said so
  put(active('c'), 'C_ACTIVE'); put(archive('c'), 'C_ARCHIVED');
  await swapBridgeNotes(root, ['b'], ['b', 'c'], known);
  if (read(active('c')) !== 'C_ACTIVE' || read(archive('c')) !== 'C_ARCHIVED') why.push('both-states-were-merged-or-moved');

  console.log(why.length ? why.join(' ') : 'ok');
" 2>"$NOTES_SWAP_ERR" || echo "swap-error")
rm -rf "$NOTES_SWAP_TMP"

if [[ "$NOTES_SWAP_RESULT" != "ok" ]]; then
    echo "Assertion failed: the bridge notes swap is broken: $NOTES_SWAP_RESULT"
    echo "--- stderr ---"; cat "$NOTES_SWAP_ERR" 2>/dev/null || true; echo "--------------"
    exit 1
fi

# The collision branch must also SAY so. Indexing the archive silently would leave the
# orphan of an interrupted run sitting on disk with nothing pointing at it: the notes are
# hand-authored, no installer step ever revisits them, and the only moment anyone can
# learn that two files now claim the same bridge is the run that made it happen.
if ! grep -qF 'archive name taken' "$NOTES_SWAP_ERR"; then
    echo "Assertion failed: an indexed archive slot was written without a WARN"
    echo "  (the .N file is the outcome; the warning is the only notice the operator gets)"
    echo "--- stderr ---"; cat "$NOTES_SWAP_ERR" 2>/dev/null || true; echo "--------------"
    exit 1
fi
if ! grep -qF 'both active and archived' "$NOTES_SWAP_ERR"; then
    echo "Assertion failed: a bridge with notes both active and archived was restored over, or silently skipped"
    echo "--- stderr ---"; cat "$NOTES_SWAP_ERR" 2>/dev/null || true; echo "--------------"
    exit 1
fi

echo "  ✓ bridge notes: parked under the outgoing bridge, restored on the way back, a set changes bridge by bridge, archives never overwritten (collision warns)"

# ─────────────────────────────────────────────
# Test 30j: an engine switch through `update` parks the findings log too
# ─────────────────────────────────────────────
# Sibling of 30i, and the half a module-level test cannot reach. `update` does not
# re-ask for servers, but the selection still moves under it — editing
# `.unikit.json` and re-running is how an engine switch arrives here, and Test 30g
# above proves the command honours it everywhere else (skills reinstalled, stale
# grants cleared). The findings log has to follow the same switch.
#
# The ordering is the whole point and it fails silently: the previous set comes
# from the BRIDGES.md on disk, and `installEngineBridges` rewrites that file. Read it
# after, and the "previous" set is the new one, the swap no-ops, and biome's findings
# sit active under fennara looking like evidence about fennara.
#
# Three steps, not two. Step 2 (biome to fennara) is about the notes: they follow the
# bridge, and whether the incoming bridge has a tree is irrelevant to that. Step 3
# (fennara to a treeless bridge) is about the sweep, and for that the incoming bridge
# MUST be treeless -- otherwise "empty" stops being the correct end state and the
# orphan-delete branch is never executed at all. Folding them into one step holds both
# assertions hostage to whether one particular server happened to grow a tree.

NOTES_CLI_DIR="$TMPDIR/update-notes-engine-switch"
mkdir -p "$NOTES_CLI_DIR"
cat > "$NOTES_CLI_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-biome-mcp": "UnityMCP" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$NOTES_CLI_DIR"

NOTES_CLI_OUT1="$TMPDIR/update-notes-cli-1.log"
(cd "$NOTES_CLI_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NOTES_CLI_OUT1" 2>&1)

# The log is user-authored (`/unikit-bridge-trap` writes it); seed it by hand, because
# the installer must only ever rename this file, never create or rewrite it.
NOTES_CLI_ACTIVE="$NOTES_CLI_DIR/.unikit/bridge-notes/unity-biome-mcp.md"
NOTES_CLI_ARCHIVE="$NOTES_CLI_DIR/.unikit/bridge-notes/archive/unity-biome-mcp.md"
mkdir -p "$(dirname "$NOTES_CLI_ACTIVE")"
echo "BIOME_FINDING" > "$NOTES_CLI_ACTIVE"

CONFIG="$NOTES_CLI_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engine = 'godot';
    c.mcp = { servers: {} };
    c.engineBridges = { selected: { 'fennara-godot-mcp': 'fennara' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
NOTES_CLI_OUT2="$TMPDIR/update-notes-cli-2.log"
(cd "$NOTES_CLI_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NOTES_CLI_OUT2" 2>&1)

if [[ -f "$NOTES_CLI_ACTIVE" ]]; then
    echo "Assertion failed: an engine switch through update left the old bridge's findings active"
    echo "  (the previous set is read from the BRIDGES.md on disk — reading it AFTER"
    echo "   installEngineBridges rewrites the file makes the swap a silent no-op)"
    echo "--- content still active ---"
    cat "$NOTES_CLI_ACTIVE"
    echo "----------------------------"
    exit 1
fi
assert_exists "$NOTES_CLI_ARCHIVE" \
    "the log is parked under the id of the bridge that produced it"
assert_contains "$NOTES_CLI_ARCHIVE" 'BIOME_FINDING' \
    "parking is a rename — the installer never rewrites note content"

# Tree -> tree. Both trees name their files the same way, so orphan-delete does not
# fire on a shared name and "empty" is not the correct end state: the replacement is
# proved by the stamp, and by the old bridge's folder being gone.
NOTES_CLI_BRIDGES="$NOTES_CLI_DIR/.unikit/system/engine-bridges"
NOTES_CLI_RULES="$NOTES_CLI_BRIDGES/fennara-godot-mcp"
assert_exists "$NOTES_CLI_RULES/INDEX.md" \
    "the incoming bridge's own rules tree is delivered"
assert_contains "$NOTES_CLI_RULES/INDEX.md" '^\| bridge \| fennara-godot-mcp \|$' \
    "the delivered tree is stamped with the bridge that replaced the previous one"
assert_not_exists "$NOTES_CLI_BRIDGES/unity-biome-mcp" \
    "nothing of the outgoing bridge's tree survives the replacement"
assert_not_contains "$NOTES_CLI_BRIDGES/BRIDGES.md" 'unity-biome-mcp' \
    "BRIDGES.md lists only the bridge that replaced the previous one"

# Step 3 - the sweep. Deliberately separated from step 2: there the assertion is that
# the notes follow the bridge, here that the outgoing bridge's tree leaves with it.
# The incoming bridge MUST be treeless, otherwise "empty" stops being the correct end
# state and with it goes the only branch on which orphan-delete runs at all. Every real
# bridge of the shipped catalog ships a tree now, so this step falls back to the fixture
# catalog (the same one test-install.sh Test 13c uses) for its one genuinely treeless one.
use_fake_mcp_catalog "two-unity-servers"
CONFIG="$NOTES_CLI_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engine = 'unity';
    c.mcp = { servers: {} };
    c.engineBridges = { selected: { 'fixture-treeless-mcp': 'FixtureTreeless' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
NOTES_CLI_OUT3="$TMPDIR/update-notes-cli-3.log"
(cd "$NOTES_CLI_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$NOTES_CLI_OUT3" 2>&1)
unuse_fake_mcp_catalog

assert_not_exists "$NOTES_CLI_RULES" \
    "a switch to a treeless bridge sweeps the outgoing bridge's rules tree (the folder does not survive)"
assert_contains "$NOTES_CLI_BRIDGES/BRIDGES.md" '^## fixture-treeless-mcp$' \
    "BRIDGES.md lists the bridge that was selected last"

echo "  ✓ bridge notes: an engine switch parks the log; a switch to a treeless bridge sweeps the tree"

# ─────────────────────────────────────────────
# Test 30k: ultra-plan-read.md is delivered on update — the ONLY mechanical guard for
# the update.ts wiring of installUltraPlanReadContract. Without it a missing update.ts
# call is invisible: the function stays called from init.ts, so neither lint nor knip
# sees an unused export, and test-install.sh's own projects are also set up via `update`,
# not `init` — the init.ts call site is reached by no smoke test at all; SA-1 in
# scripts/test-skills.sh is its only guard. DEVPRIN_DIR
# ran `update` with no prior `init`, so the file existing proves update.ts calls the
# installer; tamper-refresh confirms it is flat-rewritten from data/ too (mirror of 30b).
# Placed last in the 30-family so the numbering reads in order. By then Test 30e has
# switched this project's engine MCP, which is harmless here on purpose: the asset is
# engine- and agent-agnostic and is rewritten on every update regardless of selection.
# ─────────────────────────────────────────────
ULTRA_READ="$DEVPRIN_DIR/.unikit/system/ultra-plan-read.md"
assert_exists "$ULTRA_READ" "ultra-plan-read.md must be installed on update (system asset, update.ts wiring)"

echo "UR_TAMPERED_BY_TEST" >> "$ULTRA_READ"

DEVPRIN_OUT8="$TMPDIR/update-ultra-read-8.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT8" 2>&1)

if grep -q "UR_TAMPERED_BY_TEST" "$ULTRA_READ"; then
    echo "Assertion failed: update did NOT refresh ultra-plan-read.md from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ ultra-plan-read.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30l: research-link.md is delivered on update — the ONLY mechanical guard for the
# update.ts wiring of installResearchLinkContract. Same shape as 30k: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms it is flat-rewritten from data/ too. The init.ts call site is
# SA-1's job (scripts/test-skills.sh), same as above.
# ─────────────────────────────────────────────
RESEARCH_LINK="$DEVPRIN_DIR/.unikit/system/research-link.md"
assert_exists "$RESEARCH_LINK" "research-link.md must be installed on update (system asset, update.ts wiring)"

echo "RL_TAMPERED_BY_TEST" >> "$RESEARCH_LINK"

DEVPRIN_OUT9="$TMPDIR/update-research-link-9.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT9" 2>&1)

if grep -q "RL_TAMPERED_BY_TEST" "$RESEARCH_LINK"; then
    echo "Assertion failed: update did NOT refresh research-link.md from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ research-link.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30l2: research-hash.mjs is delivered on update — the update.ts wiring of
# installResearchHashScript. Same shape as 30l. The init.ts call site is SA-1's job.
# ─────────────────────────────────────────────
RESEARCH_HASH="$DEVPRIN_DIR/.unikit/system/research-hash.mjs"
assert_exists "$RESEARCH_HASH" "research-hash.mjs must be installed on update (system asset, update.ts wiring)"

echo "// RH_TAMPERED_BY_TEST" >> "$RESEARCH_HASH"

DEVPRIN_OUT_RH="$TMPDIR/update-research-hash.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT_RH" 2>&1)

if grep -q "RH_TAMPERED_BY_TEST" "$RESEARCH_HASH"; then
    echo "Assertion failed: update did NOT refresh research-hash.mjs from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ research-hash.mjs: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30l3: tree-hash.mjs is delivered on update — the update.ts wiring of
# installTreeHashScript. Same shape as 30l2. The init.ts call site is SA-1's job.
# ─────────────────────────────────────────────
TREE_HASH="$DEVPRIN_DIR/.unikit/system/tree-hash.mjs"
assert_exists "$TREE_HASH" "tree-hash.mjs must be installed on update (system asset, update.ts wiring)"

echo "// TH_TAMPERED_BY_TEST" >> "$TREE_HASH"

DEVPRIN_OUT_TH="$TMPDIR/update-tree-hash.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT_TH" 2>&1)

if grep -q "TH_TAMPERED_BY_TEST" "$TREE_HASH"; then
    echo "Assertion failed: update did NOT refresh tree-hash.mjs from data/ (tamper marker still present)"
    exit 1
fi

echo "  ✓ tree-hash.mjs: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30m: plan-boundaries.md is delivered on update — the ONLY mechanical guard for the
# update.ts wiring of installPlanBoundariesContract. Same shape as 30l: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms it is flat-rewritten from data/ too. init.ts is SA-1's job.
# ─────────────────────────────────────────────
PLAN_BOUNDARIES="$DEVPRIN_DIR/.unikit/system/plan-boundaries.md"
assert_exists "$PLAN_BOUNDARIES" "plan-boundaries.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$PLAN_BOUNDARIES"

DEVPRIN_OUT10="$TMPDIR/update-plan-boundaries.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT10" 2>&1)

if ! grep -q "^## Plan start$" "$PLAN_BOUNDARIES"; then
    echo "Assertion failed: update did NOT refresh plan-boundaries.md from data/ (## Plan start missing)"
    exit 1
fi

echo "  ✓ plan-boundaries.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30n: merge-analysis.md is delivered on update — the ONLY mechanical guard for the
# update.ts wiring of installMergeAnalysisContract. Same shape as 30m: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms it is flat-rewritten from data/ too. init.ts is SA-1's job.
# ─────────────────────────────────────────────
MERGE_ANALYSIS="$DEVPRIN_DIR/.unikit/system/merge-analysis.md"
assert_exists "$MERGE_ANALYSIS" "merge-analysis.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$MERGE_ANALYSIS"

DEVPRIN_OUT11="$TMPDIR/update-merge-analysis.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT11" 2>&1)

if ! grep -q "^## Start state$" "$MERGE_ANALYSIS"; then
    echo "Assertion failed: update did NOT refresh merge-analysis.md from data/ (## Start state missing)"
    exit 1
fi

echo "  ✓ merge-analysis.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30o: balance-handback.md is delivered on update — same shape as 30n: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms the flat rewrite from data/. init.ts is SA-1's job.
# ─────────────────────────────────────────────
BALANCE_HANDBACK="$DEVPRIN_DIR/.unikit/system/balance-handback.md"
assert_exists "$BALANCE_HANDBACK" "balance-handback.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$BALANCE_HANDBACK"

DEVPRIN_OUT12="$TMPDIR/update-balance-handback.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT12" 2>&1)

if ! grep -q "^## Header$" "$BALANCE_HANDBACK"; then
    echo "Assertion failed: update did NOT refresh balance-handback.md from data/ (## Header missing)"
    exit 1
fi

echo "  ✓ balance-handback.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30p: prototype-profile.md is delivered on update — same shape as 30o: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms the flat rewrite from data/. init.ts is SA-1's job.
# ─────────────────────────────────────────────
PROTOTYPE_PROFILE="$DEVPRIN_DIR/.unikit/system/prototype-profile.md"
assert_exists "$PROTOTYPE_PROFILE" "prototype-profile.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$PROTOTYPE_PROFILE"

DEVPRIN_OUT13="$TMPDIR/update-prototype-profile.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT13" 2>&1)

if ! grep -q "^## Branch and base$" "$PROTOTYPE_PROFILE"; then
    echo "Assertion failed: update did NOT refresh prototype-profile.md from data/ (## Branch and base missing)"
    exit 1
fi

echo "  ✓ prototype-profile.md: update installs + refreshes from data/ (update.ts wiring)"

# Test 30tw: test-run-width.md is delivered on update — same shape as 30s: DEVPRIN_DIR ran `update` with no
# prior `init`, so the file existing proves update.ts calls the installer; tamper-refresh confirms the flat rewrite.
TRW_FILE="$DEVPRIN_DIR/.unikit/system/test-run-width.md"
assert_exists "$TRW_FILE" "test-run-width.md must be installed on update (system asset, update.ts wiring)"
echo "tampered" > "$TRW_FILE"
TRW_OUT="$TMPDIR/update-test-run-width.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TRW_OUT" 2>&1)
if ! grep -q '^## Run width$' "$TRW_FILE"; then
    echo "Assertion failed: update did NOT refresh test-run-width.md from data/ (## Run width missing)"
    exit 1
fi
echo "  ✓ test-run-width.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30s: subagent-arguments.md is delivered on update — same shape as 30p: DEVPRIN_DIR ran
# `update` with no prior `init`, so the file existing proves update.ts calls the installer;
# tamper-refresh confirms the flat rewrite from data/. init.ts is SA-1's job.
# ─────────────────────────────────────────────
SUBAGENT_ARGS="$DEVPRIN_DIR/.unikit/system/subagent-arguments.md"
assert_exists "$SUBAGENT_ARGS" "subagent-arguments.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$SUBAGENT_ARGS"

DEVPRIN_OUT14="$TMPDIR/update-subagent-arguments.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT14" 2>&1)

if ! grep -q "^## The two arguments, settled separately$" "$SUBAGENT_ARGS"; then
    echo "Assertion failed: update did NOT refresh subagent-arguments.md from data/ (## The two arguments, settled separately missing)"
    exit 1
fi

echo "  ✓ subagent-arguments.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30r: subagent-roles.md is delivered on update — same shape as 30s: DEVPRIN_DIR ran `update` with no
# prior `init`, so the file existing proves update.ts calls the installer; tamper-refresh confirms the flat
# rewrite from data/. init.ts is SA-1's job.
# ─────────────────────────────────────────────
SUBAGENT_ROLES="$DEVPRIN_DIR/.unikit/system/subagent-roles.md"
assert_exists "$SUBAGENT_ROLES" "subagent-roles.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$SUBAGENT_ROLES"

DEVPRIN_OUT15="$TMPDIR/update-subagent-roles.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT15" 2>&1)

if ! grep -q "^## The three roles$" "$SUBAGENT_ROLES"; then
    echo "Assertion failed: update did NOT refresh subagent-roles.md from data/ (## The three roles missing)"
    exit 1
fi

echo "  ✓ subagent-roles.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30u: user-questions.md is delivered on update — same shape as 30s: DEVPRIN_DIR ran `update` with no
# prior `init`, so the file existing proves update.ts calls the installer; tamper-refresh confirms the flat
# rewrite from data/. init.ts is SA-1's job.
# ─────────────────────────────────────────────
USER_QUESTIONS="$DEVPRIN_DIR/.unikit/system/user-questions.md"
assert_exists "$USER_QUESTIONS" "user-questions.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$USER_QUESTIONS"

DEVPRIN_OUT16="$TMPDIR/update-user-questions.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT16" 2>&1)

if ! grep -q "^## How to ask$" "$USER_QUESTIONS"; then
    echo "Assertion failed: update did NOT refresh user-questions.md from data/ (## How to ask missing)"
    exit 1
fi

echo "  ✓ user-questions.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 30cfr: config-read.md is delivered on update — same shape as 30u: DEVPRIN_DIR ran `update` with no
# prior `init`, so the file existing proves update.ts calls the installer; tamper-refresh confirms the flat
# rewrite from data/ (byte-equal). init.ts is SA-1's job.
# ─────────────────────────────────────────────
CONFIG_READ="$DEVPRIN_DIR/.unikit/system/config-read.md"
assert_exists "$CONFIG_READ" "config-read.md must be installed on update (system asset, update.ts wiring)"

echo "tampered" > "$CONFIG_READ"

DEVPRIN_OUT_CFR="$TMPDIR/update-config-read.log"
(cd "$DEVPRIN_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$DEVPRIN_OUT_CFR" 2>&1)

if ! cmp -s "$CONFIG_READ" "$ROOT_DIR/data/config-read.md"; then
    echo "Assertion failed: update did NOT refresh config-read.md from data/ (not byte-equal to the source)"
    exit 1
fi

echo "  ✓ config-read.md: update installs + refreshes from data/ (update.ts wiring)"

# ─────────────────────────────────────────────
# Test 31: `update --install-new` installs newly added package skills
# non-interactively AND bootstraps the rules of a module whose first skill just
# arrived (closes the gap: opting into game-design skills delivers gd rules).
# Counterpart to Test 15 (no flag / no TTY -> skipped, back-compat).
# ─────────────────────────────────────────────
INSTALLNEW_DIR="$TMPDIR/update-install-new"
mkdir -p "$INSTALLNEW_DIR"
cat > "$INSTALLNEW_DIR/.unikit.json" << 'EOF'
{
  "version": "1.1.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    { "id": "claude", "skillsDir": ".claude/skills", "subagentsDir": ".claude/agents", "installedSkills": ["unikit"], "installedSubagents": [] }
  ],
  "rules": { "installed": { "version": "1.1.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$INSTALLNEW_DIR"

INSTALLNEW_OUT="$TMPDIR/update-install-new.log"
(cd "$INSTALLNEW_DIR" && node "$ROOT_DIR/dist/cli/index.js" update --install-new > "$INSTALLNEW_OUT" 2>&1)

assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-spec/SKILL.md" \
    "update --install-new installed a new game-design skill (unikit-gd-spec)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-recon/SKILL.md" \
    "update --install-new installed the new brownfield recon skill (unikit-gd-recon)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-recon/references/code-recon.md" \
    "unikit-gd-recon's shared code-recon.md engine travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-docs/SKILL.md" \
    "update --install-new installed the new GDD-render skill (unikit-gd-docs)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-balance/SKILL.md" \
    "update --install-new installed the new balance skill (unikit-gd-balance)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-balance/references/mode-ingest.md" \
    "unikit-gd-balance references travel under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-balance/references/template-checkpoints.md" \
    "unikit-gd-balance template-checkpoints.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/SKILL.md" \
    "update --install-new installed the new experiment skill (unikit-gd-experiment)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/references/storage-and-index.md" \
    "unikit-gd-experiment references travel under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/references/template-experiment.md" \
    "unikit-gd-experiment template-experiment.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/references/from-research.md" \
    "unikit-gd-experiment from-research.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/references/mode-think.md" \
    "unikit-gd-experiment mode-think.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-experiment/references/design-notes.md" \
    "unikit-gd-experiment design-notes.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-gd-explore/references/experiment-lens.md" \
    "unikit-gd-explore experiment-lens.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-archive/SKILL.md" \
    "update --install-new installed the new plan-archive skill (unikit-archive)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-archive/references/plans.md" \
    "unikit-archive plans.md travels under references/ (non-flat copyDirectory)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-pr/SKILL.md" \
    "update --install-new installed the new pull-request skill (unikit-pr)"
assert_exists "$INSTALLNEW_DIR/.claude/skills/unikit-plan/SKILL.md" \
    "update --install-new installed a new code skill (unikit-plan)"
assert_contains "$INSTALLNEW_OUT" "new skill installed" "new-skill-installed reason text appears"
assert_contains "$INSTALLNEW_OUT" "Bootstrapped" "bootstrap headline line printed for newly installed module(s)"
assert_exists "$INSTALLNEW_DIR/.unikit/memory/gamedesign/core/balance.md" \
    "gamedesign rules bootstrapped after its first skill was installed (gap closed)"

echo "  ✓ update --install-new: new skills installed + module rules bootstrapped"

# ─────────────────────────────────────────────
# Test 32: `--install-new --skip-new` together -> --skip-new wins (conservative:
# never install new skills when the user explicitly asked to skip). No new
# skills installed, no module-rule bootstrap.
# ─────────────────────────────────────────────
BOTHFLAGS_DIR="$TMPDIR/update-both-flags"
mkdir -p "$BOTHFLAGS_DIR"
cat > "$BOTHFLAGS_DIR/.unikit.json" << 'EOF'
{
  "version": "1.1.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    { "id": "claude", "skillsDir": ".claude/skills", "subagentsDir": ".claude/agents", "installedSkills": ["unikit"], "installedSubagents": [] }
  ],
  "rules": { "installed": { "version": "1.1.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$BOTHFLAGS_DIR"

BOTHFLAGS_OUT="$TMPDIR/update-both-flags.log"
(cd "$BOTHFLAGS_DIR" && node "$ROOT_DIR/dist/cli/index.js" update --install-new --skip-new > "$BOTHFLAGS_OUT" 2>&1)

assert_not_exists "$BOTHFLAGS_DIR/.claude/skills/unikit-gd-spec" \
    "--skip-new wins over --install-new: no new game-design skill installed"
assert_not_exists "$BOTHFLAGS_DIR/.unikit/memory/gamedesign" \
    "--skip-new wins: no gamedesign rules bootstrapped"
assert_contains "$BOTHFLAGS_OUT" "new in package" \
    "new skills reported as skipped (new in package), not installed"

echo "  ✓ update --install-new --skip-new: --skip-new wins (no new skills, no bootstrap)"

# ─────────────────────────────────────────────
# Test 33: Antigravity + Kimi in ONE project — two independent trees, idempotent update
# ─────────────────────────────────────────────
# Kimi Code owns .kimi-code/ (ADR-0001); Antigravity keeps the shared .agents/. A project that
# selects both must get two trees with DIFFERENT bytes (Kimi: worker type coder + .kimi-code/mcp.json +
# adapted subagents; Antigravity: worker type self + .agents/mcp_config.json + no subagents),
# a second `update` that changes nothing in either, and a repair of one tree that leaves the
# other alone. Every hash check below is assert_same_sha, which exits 1: assert_file_unchanged
# only bumps a counter these scripts never read, so it could not fail here.
AK_DIR="$TMPDIR/update-ag-kimi"
mkdir -p "$AK_DIR"
cat > "$AK_DIR/.unikit.json" << 'EOF'
{
  "version": "1.1.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7", "github": "github" } },
  "agents": [
    {
      "id": "antigravity",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-verify"],
      "installedSubagents": []
    },
    {
      "id": "kimi",
      "skillsDir": ".kimi-code/skills",
      "subagentsDir": ".kimi-code/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-verify"],
      "installedSubagents": ["unikit-implement-coordinator", "unikit-implement-worker"]
    }
  ],
  "rules": {
    "installed": { "version": "1.1.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$AK_DIR"
seed_rule "$AK_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"

AK_AG_SKILL="$AK_DIR/.agents/skills/unikit-implement/SKILL.md"
AK_KIMI_SKILL="$AK_DIR/.kimi-code/skills/unikit-implement/SKILL.md"
AK_KIMI_COORD="$AK_DIR/.kimi-code/agents/unikit-implement-coordinator.md"
AK_KIMI_WORKER="$AK_DIR/.kimi-code/agents/unikit-implement-worker.md"
AK_AG_MCP="$AK_DIR/.agents/mcp_config.json"
AK_KIMI_MCP="$AK_DIR/.kimi-code/mcp.json"

AK_FIRST="$TMPDIR/update-ag-kimi-1.log"
(cd "$AK_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$AK_FIRST" 2>&1)

assert_contains "$AK_FIRST" "\[kimi\] Skills status:" "kimi agent status section must be printed"
assert_contains "$AK_FIRST" "\[antigravity\] Skills status:" "antigravity agent status section must be printed"
assert_exists "$AK_AG_SKILL" "antigravity must have unikit-implement installed under .agents/skills"
assert_exists "$AK_KIMI_SKILL" "kimi must have unikit-implement installed under .kimi-code/skills"
assert_exists "$AK_KIMI_COORD" "kimi must have the coordinator installed under .kimi-code/agents"
assert_not_exists "$AK_DIR/.agents/agents/unikit-implement-coordinator.md" \
    "antigravity has no subagents: the coordinator must not appear under .agents/agents"
# Searched from INSIDE .agents with relative paths: the project directory is itself named
# `update-ag-kimi`, so a search by absolute path would match every file under it.
if [[ -n "$(cd "$AK_DIR/.agents" && find . -ipath '*kimi*' 2>/dev/null)" ]]; then
    echo "Assertion failed: nothing of Kimi may live inside the shared .agents/ directory"
    (cd "$AK_DIR/.agents" && find . -ipath '*kimi*' | head -5)
    exit 1
fi

# Different bytes, each in its own agent's dialect
if cmp -s "$AK_AG_SKILL" "$AK_KIMI_SKILL"; then
    echo "Assertion failed: the Kimi and Antigravity copies of unikit-implement must differ"
    exit 1
fi
# (the substitution of {{settings_file}} is asserted by BR-13 in test-bridges.mjs: no base skill writes the variable any more)
assert_contains "$AK_KIMI_SKILL" 'subagent_type: "coder"' "kimi copy: the coder subagent type"
assert_contains "$AK_KIMI_SKILL" 'Read \.kimi-code/skills/unikit-execute/SKILL\.md in full' \
    "kimi copy: develop-agent reads its skill file from .kimi-code/skills"
# (the substitution of {{settings_file}} is asserted by BR-13 in test-bridges.mjs: no base skill writes the variable any more)
assert_contains "$AK_AG_SKILL" 'subagent_type: "self"' "antigravity copy: its own worker type"
assert_not_contains "$AK_AG_SKILL" 'subagent_type: "coder"' "antigravity copy: no Kimi rewrite"
assert_contains "$AK_AG_SKILL" 'Read \.agents/skills/unikit-execute/SKILL\.md in full' \
    "antigravity copy: develop-agent reads its skill file from the shared .agents/skills"
assert_not_contains "$AK_AG_SKILL" '\.kimi-code/skills' "antigravity copy: no Kimi skills path"
assert_not_contains "$AK_KIMI_SKILL" '\.agents/skills/unikit-execute' "kimi copy: no Antigravity skills path"

# MCP, each client in its own form
assert_contains "$AK_KIMI_MCP" '"bearerTokenEnvVar": "GITHUB_PAT"' "kimi mcp.json: the variable NAME in bearerTokenEnvVar"
assert_contains "$AK_AG_MCP" 'Bearer YOUR_GITHUB_PAT' "antigravity mcp_config.json: the placeholder"
assert_not_contains "$AK_AG_MCP" 'bearerTokenEnvVar' "antigravity mcp_config.json: no Kimi field"

# The coordinator is ADAPTED, not merely present. The hashes below only compare a file with
# itself, so they would agree just as well on an unadapted one — this is what pins the shape.
frontmatter_of "$AK_KIMI_COORD" > "$TMPDIR/ak-coord-1.fm"
assert_not_contains "$TMPDIR/ak-coord-1.fm" 'Agent\(' "kimi coordinator: no Agent(...) entry left after update"
assert_contains "$TMPDIR/ak-coord-1.fm" '^subagents:$' "kimi coordinator: update installs the adapted subagents: list"
if [[ "$(body_first_line_of "$AK_KIMI_COORD")" != '${base_prompt}' ]]; then
    echo "Assertion failed: kimi coordinator: update must install it with \${base_prompt} as the first body line"
    exit 1
fi
assert_contains "$AK_KIMI_COORD" '^Before you start, Read each file below and follow it as part of your instructions\.' \
    "kimi coordinator: update installs the skills read list (Kimi ignores the skills: field)"
assert_contains "$AK_KIMI_COORD" '^- \.kimi-code/skills/unikit-implement/SKILL\.md$' "kimi coordinator: its own skill is on the read list"

# The worker is installed with the same step: no skills: field, its two skills as real paths. The
# paths are built from the agent registry — an agent file renders {{skills_dir}} empty by design.
assert_exists "$AK_KIMI_WORKER" "kimi must have the worker installed under .kimi-code/agents"
frontmatter_of "$AK_KIMI_WORKER" > "$TMPDIR/ak-worker-1.fm"
assert_not_contains "$TMPDIR/ak-worker-1.fm" '^skills:' "kimi worker: update installs it without the skills: field"
assert_contains "$AK_KIMI_WORKER" '^- \.kimi-code/skills/unikit-execute/SKILL\.md$' "kimi worker: the execute rules are on the read list"
assert_contains "$AK_KIMI_WORKER" '^- \.kimi-code/skills/unikit-verify/SKILL\.md$' "kimi worker: the verify rules are on the read list"
assert_not_contains "$AK_KIMI_WORKER" '\{\{skills_dir\}\}' "kimi worker: no unresolved {{skills_dir}}"

AK_H_AG_SKILL="$(sha_of "$AK_AG_SKILL")"
AK_H_KIMI_SKILL="$(sha_of "$AK_KIMI_SKILL")"
AK_H_KIMI_COORD="$(sha_of "$AK_KIMI_COORD")"
AK_H_KIMI_WORKER="$(sha_of "$AK_KIMI_WORKER")"
AK_H_AG_MCP="$(sha_of "$AK_AG_MCP")"
AK_H_KIMI_MCP="$(sha_of "$AK_KIMI_MCP")"

# Second run: nothing changes in either tree
AK_SECOND="$TMPDIR/update-ag-kimi-2.log"
(cd "$AK_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$AK_SECOND" 2>&1)
[[ "$(grep -c 'changed: 0' "$AK_SECOND")" -eq 2 ]] || {
    echo "Assertion failed: both agents must report changed: 0 on the second update"
    grep -n 'changed:' "$AK_SECOND" | head -6
    exit 1
}
assert_not_contains "$AK_SECOND" "Local modifications detected" "an idle second update must warn about nothing"
assert_same_sha "$AK_AG_SKILL" "$AK_H_AG_SKILL" "second update rewrote the Antigravity skill"
assert_same_sha "$AK_KIMI_SKILL" "$AK_H_KIMI_SKILL" "second update rewrote the Kimi skill"
assert_same_sha "$AK_KIMI_COORD" "$AK_H_KIMI_COORD" "second update rewrote the adapted Kimi coordinator"
assert_same_sha "$AK_KIMI_WORKER" "$AK_H_KIMI_WORKER" "second update rewrote the adapted Kimi worker"
assert_same_sha "$AK_AG_MCP" "$AK_H_AG_MCP" "second update rewrote the Antigravity MCP file"
assert_same_sha "$AK_KIMI_MCP" "$AK_H_KIMI_MCP" "second update rewrote the Kimi MCP file"

# A tampered Kimi subagent is repaired to the ADAPTED text, not to the raw source
printf '\nTAMPER-KIMI\n' >> "$AK_KIMI_COORD"
printf '\nTAMPER-KIMI\n' >> "$AK_KIMI_WORKER"
AK_THIRD="$TMPDIR/update-ag-kimi-3.log"
(cd "$AK_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$AK_THIRD" 2>&1)
assert_contains "$AK_THIRD" "Local modifications detected in subagent" "tampered Kimi subagent must be reported"
assert_not_contains "$AK_KIMI_COORD" 'TAMPER-KIMI' "update must overwrite the tampered Kimi coordinator"
frontmatter_of "$AK_KIMI_COORD" > "$TMPDIR/ak-coord-3.fm"
assert_contains "$TMPDIR/ak-coord-3.fm" '^subagents:$' "the repair must restore the ADAPTED coordinator, not the raw source"
if [[ "$(body_first_line_of "$AK_KIMI_COORD")" != '${base_prompt}' ]]; then
    echo "Assertion failed: the repaired coordinator must start its body with \${base_prompt}"
    exit 1
fi
assert_same_sha "$AK_KIMI_COORD" "$AK_H_KIMI_COORD" \
    "the repaired coordinator must be byte-identical to the adapted install (subagents: + \${base_prompt})"
assert_contains "$AK_KIMI_COORD" '^Before you start, Read each file below and follow it as part of your instructions\.' \
    "the repaired coordinator must carry the skills read list again"
assert_not_contains "$AK_KIMI_WORKER" 'TAMPER-KIMI' "update must overwrite the tampered Kimi worker"
assert_contains "$AK_KIMI_WORKER" '^- \.kimi-code/skills/unikit-execute/SKILL\.md$' \
    "the repaired worker must carry the skills read list again, not the raw source"
assert_same_sha "$AK_KIMI_WORKER" "$AK_H_KIMI_WORKER" \
    "the repaired worker must be byte-identical to the adapted install (read list, no skills: field)"

# Independence: tampering with one tree is repaired there and leaves the other alone
printf '\nTAMPER-AG\n' >> "$AK_AG_SKILL"
AK_FOURTH="$TMPDIR/update-ag-kimi-4.log"
(cd "$AK_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$AK_FOURTH" 2>&1)
assert_contains "$AK_FOURTH" "Local modifications detected" "tampered Antigravity skill must be reported"
assert_not_contains "$AK_AG_SKILL" 'TAMPER-AG' "update must overwrite the tampered Antigravity skill"
assert_same_sha "$AK_AG_SKILL" "$AK_H_AG_SKILL" "the repaired Antigravity skill must match the first install"
assert_same_sha "$AK_KIMI_SKILL" "$AK_H_KIMI_SKILL" "repairing the Antigravity tree touched the Kimi tree"

echo "  ✓ Antigravity + Kimi: independent trees, idempotent update, per-tree tamper refresh"

# ─────────────────────────────────────────────
# Test 34: the universal agent — next to Claude Code (one .mcp.json), refused next to Antigravity
# ─────────────────────────────────────────────
# Universal / Other writes the shared .agents/skills and Claude Code's .mcp.json. Next to Claude it is
# an ordinary two-agent project: two trees with different bytes, one MCP file written by one writer,
# an idle second update, a per-tree repair. Next to Antigravity — the other agent of .agents/skills —
# `update` must stop before it writes anything. The exit code is asserted by hand: assert_exit and
# assert_cmd_exit report through the soft fail() these scripts never read.
UC_DIR="$TMPDIR/update-universal-claude"
mkdir -p "$UC_DIR"
cat > "$UC_DIR/.unikit.json" << 'EOF'
{
  "version": "1.1.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7", "github": "github" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-verify"],
      "installedSubagents": []
    },
    {
      "id": "universal",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.1.0", "modules": { "code": { "core": ["code-style"], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$UC_DIR"
seed_rule "$UC_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"

UC_CLAUDE_SKILL="$UC_DIR/.claude/skills/unikit-implement/SKILL.md"
UC_UNI_SKILL="$UC_DIR/.agents/skills/unikit-implement/SKILL.md"
# The subagent-arguments pointer (it names `subagents.model.<agent>.<role>`) is carried by every skill that can
# launch a subagent, unikit-implement included; unikit-plan is the one checked here, and it is in both agents' installedSkills.
UC_CLAUDE_PLAN="$UC_DIR/.claude/skills/unikit-plan/SKILL.md"
UC_UNI_PLAN="$UC_DIR/.agents/skills/unikit-plan/SKILL.md"
UC_MCP="$UC_DIR/.mcp.json"

UC_FIRST="$TMPDIR/update-uc-1.log"
(cd "$UC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$UC_FIRST" 2>&1)

assert_contains "$UC_FIRST" "\[universal\] Skills status:" "universal agent status section must be printed"
assert_contains "$UC_FIRST" "\[claude\] Skills status:" "claude agent status section must be printed"
assert_exists "$UC_CLAUDE_SKILL" "claude must have unikit-implement installed under .claude/skills"
assert_exists "$UC_UNI_SKILL" "universal must have unikit-implement installed under .agents/skills"
assert_not_exists "$UC_DIR/.agents/agents" "universal has no subagents: no .agents/agents directory"
assert_not_exists "$UC_DIR/.agents/rules" "universal writes no guardrails file"

# Same vocabulary, different bytes: the directory, the config key and the model default differ
if cmp -s "$UC_CLAUDE_SKILL" "$UC_UNI_SKILL"; then
    echo "Assertion failed: the Claude and universal copies of unikit-implement must differ"
    exit 1
fi
assert_contains "$UC_CLAUDE_SKILL" 'subagent_type: "general-purpose"' "claude copy: the Claude worker type"
assert_contains "$UC_UNI_SKILL" 'subagent_type: "general-purpose"' "universal copy: the same Claude worker type"
assert_contains "$UC_CLAUDE_SKILL" 'Call the Skill tool with skill "unikit-execute" and pass the text after the colon' "claude copy: develop-agent calls the Skill tool"
assert_not_contains "$UC_CLAUDE_SKILL" 'Read \.claude/skills/unikit-execute/SKILL\.md in full' "claude copy: no file-read form"
assert_contains "$UC_UNI_SKILL" 'Read \.agents/skills/unikit-execute/SKILL\.md in full' "universal copy: develop-agent reads the skill file"
assert_not_contains "$UC_UNI_SKILL" 'Call the Skill tool with skill' "universal copy: no Skill-tool form"
assert_exists "$UC_CLAUDE_PLAN" "claude must have unikit-plan installed (it carries the subagent-arguments pointer)"
assert_exists "$UC_UNI_PLAN" "universal must have unikit-plan installed (it carries the subagent-arguments pointer)"
assert_contains "$UC_CLAUDE_PLAN" 'subagents\.model\.claude' "claude copy: its own config key"
assert_contains "$UC_UNI_PLAN" 'subagents\.model\.universal' "universal copy: its own config key"
assert_not_contains "$UC_UNI_PLAN" 'subagents\.model\.claude' "universal copy: not the Claude key"

# One MCP file for both, written once
assert_exists "$UC_MCP" "update must write the shared .mcp.json"
assert_contains "$UC_MCP" '"context7"' "the shared .mcp.json carries the Context7 server"
assert_contains "$UC_MCP" 'Bearer \$\{GITHUB_PAT\}' "the shared .mcp.json carries the GitHub token as a \${GITHUB_PAT} reference"
UC_KEYS=$(node -e "const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); process.stdout.write(Object.keys(j.mcpServers).sort().join(','));" "$UC_MCP")
[[ "$UC_KEYS" == "context7,github" ]] || {
    echo "Assertion failed: the shared .mcp.json must hold exactly the servers context7 and github, got: $UC_KEYS"
    exit 1
}

UC_H_CLAUDE_SKILL="$(sha_of "$UC_CLAUDE_SKILL")"
UC_H_UNI_SKILL="$(sha_of "$UC_UNI_SKILL")"
UC_H_MCP="$(sha_of "$UC_MCP")"

# Second run: nothing changes in either tree or in the shared MCP file
UC_SECOND="$TMPDIR/update-uc-2.log"
(cd "$UC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$UC_SECOND" 2>&1)
[[ "$(grep -c 'changed: 0' "$UC_SECOND")" -eq 2 ]] || {
    echo "Assertion failed: both agents must report changed: 0 on the second update"
    grep -n 'changed:' "$UC_SECOND" | head -6
    exit 1
}
assert_not_contains "$UC_SECOND" "Local modifications detected" "an idle second update must warn about nothing"
assert_same_sha "$UC_CLAUDE_SKILL" "$UC_H_CLAUDE_SKILL" "second update rewrote the Claude skill"
assert_same_sha "$UC_UNI_SKILL" "$UC_H_UNI_SKILL" "second update rewrote the universal skill"
assert_same_sha "$UC_MCP" "$UC_H_MCP" "second update rewrote the shared .mcp.json"

# A tampered universal skill is repaired there and the Claude tree and the MCP file are left alone
printf '\nTAMPER-UNI\n' >> "$UC_UNI_SKILL"
UC_THIRD="$TMPDIR/update-uc-3.log"
(cd "$UC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$UC_THIRD" 2>&1)
assert_contains "$UC_THIRD" "Local modifications detected" "tampered universal skill must be reported"
assert_not_contains "$UC_UNI_SKILL" 'TAMPER-UNI' "update must overwrite the tampered universal skill"
assert_same_sha "$UC_UNI_SKILL" "$UC_H_UNI_SKILL" "the repaired universal skill must match the first install"
assert_same_sha "$UC_CLAUDE_SKILL" "$UC_H_CLAUDE_SKILL" "repairing the universal tree touched the Claude tree"
assert_same_sha "$UC_MCP" "$UC_H_MCP" "repairing the universal tree rewrote the shared .mcp.json"

# Universal next to Antigravity (a hand-edited .unikit.json): refused before anything is written
UX_DIR="$TMPDIR/update-universal-antigravity"
mkdir -p "$UX_DIR"
cat > "$UX_DIR/.unikit.json" << 'EOF'
{
  "version": "1.1.0",
  "language": "en",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "antigravity",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    },
    {
      "id": "universal",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.1.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$UX_DIR"
UX_H_CONFIG="$(sha_of "$UX_DIR/.unikit.json")"

UX_UPDATE="$TMPDIR/update-ux-update.log"
set +e
(cd "$UX_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$UX_UPDATE" 2>&1)
UX_UPDATE_CODE=$?
set -e
[[ "$UX_UPDATE_CODE" -eq 1 ]] || {
    echo "Assertion failed: update on Antigravity + universal must exit 1, got $UX_UPDATE_CODE"
    cat "$UX_UPDATE"
    exit 1
}
assert_contains "$UX_UPDATE" 'Antigravity and Universal / Other' "the refusal must name both agents"
assert_contains "$UX_UPDATE" '\.agents/skills' "the refusal must name the shared directory"
assert_contains "$UX_UPDATE" 'Select only one of them' "the refusal must say how to fix it"
assert_not_exists "$UX_DIR/.agents" "the refused update must write no skills"
assert_same_sha "$UX_DIR/.unikit.json" "$UX_H_CONFIG" "the refused update must not rewrite .unikit.json"

# The extension commands that write skills are guarded the same way (list is read-only and is not)
for UX_EXT_ARGS in "remove not-installed" "update"; do
    UX_EXT="$TMPDIR/update-ux-ext.log"
    set +e
    # shellcheck disable=SC2086
    (cd "$UX_DIR" && node "$ROOT_DIR/dist/cli/index.js" extension $UX_EXT_ARGS > "$UX_EXT" 2>&1)
    UX_EXT_CODE=$?
    set -e
    [[ "$UX_EXT_CODE" -eq 1 ]] || {
        echo "Assertion failed: 'extension $UX_EXT_ARGS' on Antigravity + universal must exit 1, got $UX_EXT_CODE"
        cat "$UX_EXT"
        exit 1
    }
    assert_contains "$UX_EXT" 'Antigravity and Universal / Other' "'extension $UX_EXT_ARGS' must name both agents"
    assert_not_contains "$UX_EXT" 'is not installed' "'extension $UX_EXT_ARGS' must stop at the guard, not at its own check"
done
assert_not_exists "$UX_DIR/.agents" "the refused extension commands must write no skills"

echo "  ✓ universal: next to Claude one .mcp.json and an idle second update with per-tree repair; next to Antigravity update and extension commands stop with exit 1 before writing"

# ─────────────────────────────────────────────
# Test 35: skill renames — the new name takes the old one's place, per agent, with no question
# ─────────────────────────────────────────────
# unikit-mcp-trap / unikit-mcp-audit became unikit-bridge-trap / unikit-bridge-audit in 3.0.0.
# Without the rename table a project would lose both skills in CI: the old directory is removed
# as "not in the package", and the new name is only "new" (skipped without --install-new).
#
# Two agents. The first has both old skills installed; the second never had them and must NOT
# get the new ones (the set of newly offered skills is global, the rename is per agent).
# A skill-context directory of the old name belongs to the user: it is named, not moved.

RENAME_DIR="$TMPDIR/update-skill-rename"
mkdir -p "$RENAME_DIR/.claude/skills/unikit-mcp-trap" "$RENAME_DIR/.claude/skills/unikit-mcp-audit" \
         "$RENAME_DIR/.unikit/skill-context/unikit-mcp-trap"
echo "OLD TRAP" > "$RENAME_DIR/.claude/skills/unikit-mcp-trap/SKILL.md"
echo "OLD AUDIT" > "$RENAME_DIR/.claude/skills/unikit-mcp-audit/SKILL.md"
echo "MY OVERRIDE" > "$RENAME_DIR/.unikit/skill-context/unikit-mcp-trap/SKILL.md"
cat > "$RENAME_DIR/.unikit.json" << 'EOF'
{
  "version": "2.5.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-mcp-trap", "unikit-mcp-audit"],
      "installedSubagents": []
    },
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$RENAME_DIR"

RENAME_OUT1="$TMPDIR/update-skill-rename-1.log"
(cd "$RENAME_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$RENAME_OUT1" 2>&1)

assert_exists "$RENAME_DIR/.claude/skills/unikit-bridge-trap/SKILL.md" "rename: the first agent gets the new trap skill without --install-new"
assert_exists "$RENAME_DIR/.claude/skills/unikit-bridge-audit/SKILL.md" "rename: the first agent gets the new audit skill without --install-new"
assert_not_exists "$RENAME_DIR/.claude/skills/unikit-mcp-trap" "rename: the old trap directory is gone"
assert_not_exists "$RENAME_DIR/.claude/skills/unikit-mcp-audit" "rename: the old audit directory is gone"
assert_not_exists "$RENAME_DIR/.codex/skills/unikit-bridge-trap" "rename: an agent that never had the old skill does not get the new one"
assert_not_exists "$RENAME_DIR/.codex/skills/unikit-bridge-audit" "rename: ...nor the other one"

RENAME_STATE=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const claude = c.agents.find(a => a.id === 'claude'), codex = c.agents.find(a => a.id === 'codex');
  process.stdout.write(JSON.stringify({
    installed: claude.installedSkills.filter(s => /trap|audit/.test(s)).sort(),
    managed: Object.keys(claude.managedSkills || {}).filter(s => /trap|audit/.test(s)).sort(),
    codex: codex.installedSkills.filter(s => /trap|audit/.test(s)),
  }));
" "$RENAME_DIR/.unikit.json")
if [[ "$RENAME_STATE" == '{"installed":["unikit-bridge-audit","unikit-bridge-trap"],"managed":["unikit-bridge-audit","unikit-bridge-trap"],"codex":[]}' ]]; then
    echo "  ✓ rename: installedSkills and managedSkills carry the new names, the other agent none"
else
    echo "Assertion failed: renamed skills are not recorded as expected: $RENAME_STATE"
    exit 1
fi

assert_contains "$RENAME_OUT1" 'renamed from unikit-mcp-trap' "rename: the report says the new skill replaces the old one"
assert_contains "$RENAME_OUT1" 'renamed from unikit-mcp-audit' "rename: ...for both skills"
assert_not_contains "$RENAME_OUT1" 'unikit-bridge-trap (new in package)' "rename: a rename target is not offered as a new skill"
assert_contains "$RENAME_OUT1" 'renamed skill' "rename: the user's skill-context of the old name is named in a warning"
assert_exists "$RENAME_DIR/.unikit/skill-context/unikit-mcp-trap/SKILL.md" "rename: the user's own directory is left where it is"

# Idempotence: the old names are gone, the new ones match their hash.
RENAME_SHA=$(sha_of "$RENAME_DIR/.unikit.json")
RENAME_SKILL_SHA=$(sha_of "$RENAME_DIR/.claude/skills/unikit-bridge-trap/SKILL.md")
RENAME_OUT2="$TMPDIR/update-skill-rename-2.log"
(cd "$RENAME_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$RENAME_OUT2" 2>&1)
assert_same_sha "$RENAME_DIR/.unikit.json" "$RENAME_SHA" "rename: a second update leaves .unikit.json byte-identical"
assert_same_sha "$RENAME_DIR/.claude/skills/unikit-bridge-trap/SKILL.md" "$RENAME_SKILL_SHA" "rename: ...and the renamed skill"
assert_not_contains "$RENAME_OUT2" 'renamed from' "rename: nothing is renamed twice"
echo "  ✓ skill renames: per agent, without a question, reported once, idempotent"

# Test 35b: an extension that REPLACED a base skill which has been renamed. `update` removes the old
# directory (and the replacement in it) and installs the new base skill; the replacement has to come
# back under the new name, and the record in .unikit.json has to follow.
RENAME_EXT_DIR="$TMPDIR/update-skill-rename-ext"
mkdir -p "$RENAME_EXT_DIR/.claude/skills/unikit-mcp-trap" "$RENAME_EXT_DIR/.unikit/extensions/ext-old/skills/trap"
printf -- '---\nname: unikit-mcp-trap\ndescription: Trap replaced by an extension\n---\n\n# Custom Trap (from extension)\n' > "$RENAME_EXT_DIR/.unikit/extensions/ext-old/skills/trap/SKILL.md"
cp "$RENAME_EXT_DIR/.unikit/extensions/ext-old/skills/trap/SKILL.md" "$RENAME_EXT_DIR/.claude/skills/unikit-mcp-trap/SKILL.md"
cat > "$RENAME_EXT_DIR/.unikit/extensions/ext-old/extension.json" << 'EOF'
{ "name": "ext-old", "version": "1.0.0", "replaces": { "skills/trap": "unikit-mcp-trap" } }
EOF
cat > "$RENAME_EXT_DIR/.unikit.json" << 'EOF'
{
  "version": "2.5.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-mcp-trap"],
      "installedSubagents": []
    }
  ],
  "extensions": [
    { "name": "ext-old", "source": "local", "version": "1.0.0", "replacedSkills": { "unikit-mcp-trap": "skills/trap" } }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$RENAME_EXT_DIR"
RENAME_EXT_OUT="$TMPDIR/update-skill-rename-ext.log"
(cd "$RENAME_EXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$RENAME_EXT_OUT" 2>&1)
assert_not_exists "$RENAME_EXT_DIR/.claude/skills/unikit-mcp-trap" "rename + extension: the old directory is gone"
assert_contains "$RENAME_EXT_DIR/.claude/skills/unikit-bridge-trap/SKILL.md" 'Custom Trap \(from extension\)' \
  "rename + extension: the extension's replacement is back under the new base name"
RENAME_EXT_KEYS=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(Object.keys(c.extensions[0].replacedSkills || {}).join(','));
" "$RENAME_EXT_DIR/.unikit.json")
if [[ "$RENAME_EXT_KEYS" != "unikit-bridge-trap" ]]; then
    echo "Assertion failed: the extension record should name the replaced base skill under its new name, got: $RENAME_EXT_KEYS"
    exit 1
fi
RENAME_EXT_SHA=$(sha_of "$RENAME_EXT_DIR/.claude/skills/unikit-bridge-trap/SKILL.md")
(cd "$RENAME_EXT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-skill-rename-ext-2.log" 2>&1)
assert_same_sha "$RENAME_EXT_DIR/.claude/skills/unikit-bridge-trap/SKILL.md" "$RENAME_EXT_SHA" "rename + extension: a second update keeps the replacement"
echo "  ✓ skill renames: an extension's replacement of a renamed base skill is put back under the new name"

# ─────────────────────────────────────────────
# Test 35c: unikit-devcontext became unikit-execute — one more row of the same table
# ─────────────────────────────────────────────
# The skill that only loaded context got a flow of its own and a new name. For a project that has the old
# one nothing is asked: the new name takes its place for every agent that had it and appears for no agent
# that did not, exactly as in Test 35. The user's skill-context directory of the old name is named in a
# warning and left where it is.

EXEC_DIR="$TMPDIR/update-skill-rename-execute"
mkdir -p "$EXEC_DIR/.claude/skills/unikit-devcontext" "$EXEC_DIR/.unikit/skill-context/unikit-devcontext"
echo "OLD DEVCONTEXT" > "$EXEC_DIR/.claude/skills/unikit-devcontext/SKILL.md"
echo "MY OVERRIDE" > "$EXEC_DIR/.unikit/skill-context/unikit-devcontext/SKILL.md"
cat > "$EXEC_DIR/.unikit.json" << 'EOF'
{
  "version": "2.5.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-devcontext"],
      "installedSubagents": []
    },
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$EXEC_DIR"

EXEC_OUT1="$TMPDIR/update-skill-rename-execute-1.log"
(cd "$EXEC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$EXEC_OUT1" 2>&1)

assert_exists "$EXEC_DIR/.claude/skills/unikit-execute/SKILL.md" "rename execute: the first agent gets the new skill without --install-new"
assert_contains "$EXEC_DIR/.claude/skills/unikit-execute/SKILL.md" '^name: unikit-execute$' "rename execute: the installed skill carries the new name"
assert_not_exists "$EXEC_DIR/.claude/skills/unikit-devcontext" "rename execute: the old directory is gone"
assert_not_exists "$EXEC_DIR/.codex/skills/unikit-execute" "rename execute: an agent that never had the old skill does not get the new one"

EXEC_STATE=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const claude = c.agents.find(a => a.id === 'claude'), codex = c.agents.find(a => a.id === 'codex');
  process.stdout.write(JSON.stringify({
    installed: claude.installedSkills.filter(s => /devcontext|execute/.test(s)).sort(),
    managed: Object.keys(claude.managedSkills || {}).filter(s => /devcontext|execute/.test(s)).sort(),
    codex: codex.installedSkills.filter(s => /devcontext|execute/.test(s)),
  }));
" "$EXEC_DIR/.unikit.json")
if [[ "$EXEC_STATE" == '{"installed":["unikit-execute"],"managed":["unikit-execute"],"codex":[]}' ]]; then
    echo "  ✓ rename execute: installedSkills and managedSkills carry the new name, the other agent none"
else
    echo "Assertion failed: the renamed skill is not recorded as expected: $EXEC_STATE"
    exit 1
fi

assert_contains "$EXEC_OUT1" 'renamed from unikit-devcontext' "rename execute: the report says the new skill replaces the old one"
# The agent that had the old skill never sees its replacement as "new in package"; the agent that did not have it
# sees the new skill as skipped, which is exactly "appears for no agent that did not".
EXEC_BLOCK_CLAUDE="$TMPDIR/update-skill-rename-execute-claude.block"
EXEC_BLOCK_CODEX="$TMPDIR/update-skill-rename-execute-codex.block"
awk '/^\[claude\] Skills status:/{f=1;next} /^\[codex\] /{f=0} f' "$EXEC_OUT1" > "$EXEC_BLOCK_CLAUDE"
awk '/^\[codex\] Skills status:/{f=1;next} /^\[claude\] /{f=0} f' "$EXEC_OUT1" > "$EXEC_BLOCK_CODEX"
assert_not_contains "$EXEC_BLOCK_CLAUDE" 'unikit-execute \(new in package\)' "rename execute: a rename target is not offered as a new skill to the agent that had the old one"
assert_contains "$EXEC_BLOCK_CODEX" 'unikit-execute \(new in package\)' "rename execute: the agent that never had the old skill only sees the new one as skipped"
assert_contains "$EXEC_OUT1" 'renamed skill' "rename execute: the user's skill-context of the old name is named in a warning"
assert_exists "$EXEC_DIR/.unikit/skill-context/unikit-devcontext/SKILL.md" "rename execute: the user's own directory is left where it is"

EXEC_SHA=$(sha_of "$EXEC_DIR/.unikit.json")
EXEC_SKILL_SHA=$(sha_of "$EXEC_DIR/.claude/skills/unikit-execute/SKILL.md")
EXEC_OUT2="$TMPDIR/update-skill-rename-execute-2.log"
(cd "$EXEC_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$EXEC_OUT2" 2>&1)
assert_same_sha "$EXEC_DIR/.unikit.json" "$EXEC_SHA" "rename execute: a second update leaves .unikit.json byte-identical"
assert_same_sha "$EXEC_DIR/.claude/skills/unikit-execute/SKILL.md" "$EXEC_SKILL_SHA" "rename execute: ...and the renamed skill"
assert_not_contains "$EXEC_OUT2" 'renamed from' "rename execute: nothing is renamed twice"
echo "  ✓ skill rename unikit-devcontext -> unikit-execute: per agent, without a question, reported once, idempotent"


# ─────────────────────────────────────────────
# Test 36: the grants of a command-line bridge — written for every shell the card names, narrow,
# never conferred on the roles that must not have them, and removed again when the bridge goes
# ─────────────────────────────────────────────
# Unity CLI is the first bridge of kind cli: no entry in the agent's settings file, only frontmatter
# grants of the form "<Shell>(unity <verb> *)". Removal has to recognise them as the installer's own
# (the prefix the adapter names), while a hand-written "Bash(git *)" beside them stays.

# Fixed-string assertions: the grants are full of parentheses and asterisks, which assert_contains reads as a regex.
assert_has_text() {
    if ! grep -qF "$2" "$1"; then
        echo "Assertion failed: $3"
        echo "Text: $2"
        echo "File: $1"
        exit 1
    fi
}
assert_lacks_text() {
    if grep -qF "$2" "$1"; then
        echo "Assertion failed: $3"
        echo "Text: $2"
        echo "File: $1"
        echo "--- matching lines ---"
        grep -F "$2" "$1" | head -5
        echo "----------------------"
        exit 1
    fi
}

CLIGRANT_DIR="$TMPDIR/update-cli-grants"
mkdir -p "$CLIGRANT_DIR"
cat > "$CLIGRANT_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-cli": "unity", "unity-biome-mcp": "unity-biome-mcp" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-implement", "unikit-plan", "unikit-bridge-trap"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$CLIGRANT_DIR"
CLIGRANT_OUT1="$TMPDIR/update-cli-grants-1.log"
(cd "$CLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$CLIGRANT_OUT1" 2>&1)

CLIGRANT_IMPL="$CLIGRANT_DIR/.claude/skills/unikit-implement/SKILL.md"
CLIGRANT_PLAN="$CLIGRANT_DIR/.claude/skills/unikit-plan/SKILL.md"
CLIGRANT_TRAP="$CLIGRANT_DIR/.claude/skills/unikit-bridge-trap/SKILL.md"
CLIGRANT_UNIKIT="$CLIGRANT_DIR/.claude/skills/unikit/SKILL.md"
for skill_file in "$CLIGRANT_IMPL" "$CLIGRANT_PLAN" "$CLIGRANT_TRAP" "$CLIGRANT_UNIKIT"; do
    assert_exists "$skill_file" "cli grants: $(basename "$(dirname "$skill_file")") must be installed for the grant test"
done
for verb in command status recompile test wait --version; do
    assert_has_text "$CLIGRANT_IMPL" "Bash(unity $verb *)" "cli grants: unikit-implement may run 'unity $verb' through Bash"
    assert_has_text "$CLIGRANT_IMPL" "PowerShell(unity $verb *)" "cli grants: ...and through PowerShell"
done
assert_contains "$CLIGRANT_IMPL" 'mcp__unity-biome-mcp__\*' "cli grants: the MCP bridge beside it is granted as before"
assert_has_text "$CLIGRANT_IMPL" 'Bash(git *)' "cli grants: a hand-written entry stays"
assert_lacks_text "$CLIGRANT_IMPL" 'pipeline' "cli grants: no pipeline verb is granted to anyone"
assert_has_text "$CLIGRANT_PLAN" 'Bash(unity command --detail compact *)' "cli grants: the planner reads the live catalog"
assert_has_text "$CLIGRANT_PLAN" 'PowerShell(unity command --detail compact *)' "cli grants: ...through either shell"
assert_lacks_text "$CLIGRANT_PLAN" 'Bash(unity command *)' "cli grants: the planner holds the compact listing and no broader command grant"
assert_lacks_text "$CLIGRANT_PLAN" 'Bash(unity wait' "cli grants: ...nor the wait verb"
assert_lacks_text "$CLIGRANT_PLAN" 'unity list' "cli grants: no grant for the removed list command"
assert_lacks_text "$CLIGRANT_TRAP" 'Bash(unity' "cli grants: the trap skill has none (it makes no calls)"
assert_has_text "$CLIGRANT_UNIKIT" 'Bash(unity --version *)' "cli grants: /unikit may ask the CLI for its version"
assert_has_text "$CLIGRANT_UNIKIT" 'Bash(unity status *)' "cli grants: ...and for its status"
assert_lacks_text "$CLIGRANT_UNIKIT" 'Bash(unity wait' "cli grants: /unikit waits for nothing (it only probes)"
if [[ -f "$CLIGRANT_DIR/.mcp.json" ]] && grep -qF '"unity"' "$CLIGRANT_DIR/.mcp.json"; then
    echo "Assertion failed: a command-line bridge was registered in .mcp.json"
    exit 1
fi

# Idempotence on the full selection: a second update changes nothing it wrote.
CLIGRANT_IMPL_SHA=$(sha_of "$CLIGRANT_IMPL")
CLIGRANT_CFG_SHA=$(sha_of "$CLIGRANT_DIR/.unikit.json")
(cd "$CLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-cli-grants-2.log" 2>&1)
assert_same_sha "$CLIGRANT_IMPL" "$CLIGRANT_IMPL_SHA" "cli grants: a second update leaves the executor skill byte-identical (no duplicated entries)"
assert_same_sha "$CLIGRANT_DIR/.unikit.json" "$CLIGRANT_CFG_SHA" "cli grants: ...and the config"
CLIGRANT_COUNT=$(grep -cF 'Bash(unity command *)' "$CLIGRANT_IMPL" || true)
if [[ "$CLIGRANT_COUNT" != "1" ]]; then
    echo "Assertion failed: Bash(unity command *) appears $CLIGRANT_COUNT times in $CLIGRANT_IMPL, expected 1"
    exit 1
fi

# --force reinstalls every skill from the package and injects the grants into a fresh copy: the entries are
# all there once more, and none is written twice.
(cd "$CLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update --force > "$TMPDIR/update-cli-grants-force.log" 2>&1)
for verb in command status recompile test wait --version; do
    CLIGRANT_COUNT=$(grep -cF "Bash(unity $verb *)" "$CLIGRANT_IMPL" || true)
    if [[ "$CLIGRANT_COUNT" != "1" ]]; then
        echo "Assertion failed: after update --force Bash(unity $verb *) appears $CLIGRANT_COUNT times, expected 1"
        exit 1
    fi
done
assert_has_text "$CLIGRANT_IMPL" 'PowerShell(unity command *)' "cli grants: --force keeps the PowerShell form too"
assert_has_text "$CLIGRANT_IMPL" 'mcp__unity-biome-mcp__' "cli grants: ...and the MCP grants"

# The SAME selection, but the catalog narrows: the card loses the "recompile" verb. The selection hash
# does not move (it hashes the input of the injection), so nothing reinstalls; only the removal branch can
# take the entry away, and it can do that only because it owns the prefix of the cli kind.
CLIGRANT_BRIDGES="$TMPDIR/update-cli-grants-catalog"
cp -r "$ROOT_DIR/engine-bridges" "$CLIGRANT_BRIDGES"
CARD="$CLIGRANT_BRIDGES/unity/unity-cli.json" node -e "
    const fs=require('fs'); const f=process.env.CARD;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    for (const [name,verbs] of Object.entries(c['allowed-tools'].skills)) c['allowed-tools'].skills[name]=verbs.filter(v=>v!=='recompile');
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
(cd "$CLIGRANT_DIR" && UNIKIT_BRIDGES_DIR="$CLIGRANT_BRIDGES" node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-cli-grants-3.log" 2>&1)
assert_lacks_text "$CLIGRANT_IMPL" 'unity recompile' "cli grants: a verb the card dropped is removed from the installed skill (managed prefix)"
assert_has_text "$CLIGRANT_IMPL" 'Bash(unity command *)' "cli grants: ...and the others stay"
assert_has_text "$CLIGRANT_IMPL" 'Bash(git *)' "cli grants: ...and the hand-written entry"

# A project installed from a card of the early betas: the planner held the list command, which CLI
# 1.0.0-beta.15 removed. The next update with the current card takes that grant away through the managed
# prefix and writes the compact listing in its place; the executor gets back the verb the narrowed catalog took.
CLIGRANT_OLD_PLANNER="$TMPDIR/update-cli-grants-old-planner"
cp -r "$ROOT_DIR/engine-bridges" "$CLIGRANT_OLD_PLANNER"
CARD="$CLIGRANT_OLD_PLANNER/unity/unity-cli.json" node -e "
    const fs=require('fs'); const f=process.env.CARD;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c['allowed-tools'].skills['unikit-plan']=['list'];
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
(cd "$CLIGRANT_DIR" && UNIKIT_BRIDGES_DIR="$CLIGRANT_OLD_PLANNER" node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-cli-grants-old-planner.log" 2>&1)
assert_has_text "$CLIGRANT_PLAN" 'Bash(unity list *)' "cli grants: the card of the early betas gives the planner the old list grant (seed)"
(cd "$CLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-cli-grants-current-planner.log" 2>&1)
assert_lacks_text "$CLIGRANT_PLAN" 'Bash(unity list *)' "cli grants: the next update takes the old planner grant away"
assert_lacks_text "$CLIGRANT_PLAN" 'PowerShell(unity list *)' "cli grants: ...in both shells"
assert_has_text "$CLIGRANT_PLAN" 'Bash(unity command --detail compact *)' "cli grants: ...and writes the compact listing in its place"
assert_lacks_text "$CLIGRANT_PLAN" 'Bash(unity command *)' "cli grants: ...and no broader command grant"
assert_has_text "$CLIGRANT_IMPL" 'Bash(unity recompile *)' "cli grants: the executor gets back the verb the narrowed catalog took"

# The CLI is deselected, Biome stays: every entry of the CLI disappears everywhere, the MCP grants stay.
CONFIG="$CLIGRANT_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: { 'unity-biome-mcp': 'unity-biome-mcp' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
(cd "$CLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-cli-grants-4.log" 2>&1)
for skill_file in "$CLIGRANT_IMPL" "$CLIGRANT_PLAN" "$CLIGRANT_UNIKIT"; do
    skill_label=$(basename "$(dirname "$skill_file")")
    assert_lacks_text "$skill_file" 'Bash(unity' "cli grants: after deselecting the CLI no Bash(unity entry survives in $skill_label"
    assert_lacks_text "$skill_file" 'PowerShell(unity' "cli grants: ...nor a PowerShell(unity entry in $skill_label"
done
assert_contains "$CLIGRANT_IMPL" 'mcp__unity-biome-mcp__\*' "cli grants: the MCP bridge that stays keeps its grants"
assert_has_text "$CLIGRANT_IMPL" 'Bash(git *)' "cli grants: the hand-written entry survives the removal"
echo "  ✓ cli grants: per shell, narrow, absent for the trap skill, idempotent, narrowed and removed through the managed prefix; the planner's old list grant gives way to the compact listing"

# ─────────────────────────────────────────────
# Test 36b: the command line of Biome beside the Unity CLI and the Biome MCP server — its grants are narrow per
# skill and shell, a second update changes nothing, a hand-edited tree is refreshed, and dropping the bridge
# takes its tree and its grants with it
# ─────────────────────────────────────────────
# The executors get call, list, describe and version; the planner only the catalog (list, describe); /unikit the
# version probe and the status form; the audit call and version; the trap skill nothing. No skill gets batch,
# port or doctor: the batch subcommand loses its session after the first line, port and doctor name a port that
# is gone.

BCLIGRANT_DIR="$TMPDIR/update-biome-cli-grants"
mkdir -p "$BCLIGRANT_DIR"
cat > "$BCLIGRANT_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-cli": "unity", "unity-biome-cli": "ubiome", "unity-biome-mcp": "unity-biome-mcp" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-implement", "unikit-plan", "unikit-bridge-audit", "unikit-bridge-trap"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$BCLIGRANT_DIR"
(cd "$BCLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-biome-cli-grants-1.log" 2>&1)

BCLIGRANT_IMPL="$BCLIGRANT_DIR/.claude/skills/unikit-implement/SKILL.md"
BCLIGRANT_PLAN="$BCLIGRANT_DIR/.claude/skills/unikit-plan/SKILL.md"
BCLIGRANT_UNIKIT="$BCLIGRANT_DIR/.claude/skills/unikit/SKILL.md"
BCLIGRANT_AUDIT="$BCLIGRANT_DIR/.claude/skills/unikit-bridge-audit/SKILL.md"
BCLIGRANT_TRAP="$BCLIGRANT_DIR/.claude/skills/unikit-bridge-trap/SKILL.md"
for skill_file in "$BCLIGRANT_IMPL" "$BCLIGRANT_PLAN" "$BCLIGRANT_UNIKIT" "$BCLIGRANT_AUDIT" "$BCLIGRANT_TRAP"; do
    assert_exists "$skill_file" "biome cli grants: $(basename "$(dirname "$skill_file")") must be installed for the grant test"
done
for verb in call list describe version; do
    assert_has_text "$BCLIGRANT_IMPL" "Bash(ubiome $verb *)" "biome cli grants: unikit-implement may run 'ubiome $verb' through Bash"
    assert_has_text "$BCLIGRANT_IMPL" "PowerShell(ubiome $verb *)" "biome cli grants: ...and through PowerShell"
done
for text in 'ubiome batch' 'ubiome doctor' 'ubiome port' 'uvx'; do
    assert_lacks_text "$BCLIGRANT_IMPL" "$text" "biome cli grants: unikit-implement holds no grant for '$text'"
done
assert_has_text "$BCLIGRANT_PLAN" 'Bash(ubiome list *)' "biome cli grants: the planner lists the catalog"
assert_has_text "$BCLIGRANT_PLAN" 'Bash(ubiome describe *)' "biome cli grants: ...and reads one schema"
assert_lacks_text "$BCLIGRANT_PLAN" 'Bash(ubiome call' "biome cli grants: ...and calls nothing in the editor"
assert_has_text "$BCLIGRANT_UNIKIT" 'Bash(ubiome version *)' "biome cli grants: /unikit may run the version probe"
assert_has_text "$BCLIGRANT_UNIKIT" 'Bash(ubiome call get_capabilities *)' "biome cli grants: ...and the status form"
assert_lacks_text "$BCLIGRANT_UNIKIT" 'Bash(ubiome call *)' "biome cli grants: ...and no broader call grant"
assert_has_text "$BCLIGRANT_AUDIT" 'Bash(ubiome call *)' "biome cli grants: the audit replays calls"
assert_has_text "$BCLIGRANT_AUDIT" 'Bash(ubiome version *)' "biome cli grants: ...and reads the version"
assert_lacks_text "$BCLIGRANT_AUDIT" 'Bash(ubiome list' "biome cli grants: ...and lists nothing"
assert_lacks_text "$BCLIGRANT_TRAP" 'ubiome' "biome cli grants: the trap skill has none (it makes no calls)"
assert_has_text "$BCLIGRANT_IMPL" 'Bash(unity command *)' "biome cli grants: the Unity CLI beside it is granted as before"
assert_has_text "$BCLIGRANT_IMPL" 'mcp__unity-biome-mcp__' "biome cli grants: ...and so is the Biome MCP server"

# Idempotence: a second update changes nothing it wrote, and no entry is written twice.
BCLIGRANT_IMPL_SHA=$(sha_of "$BCLIGRANT_IMPL")
BCLIGRANT_CFG_SHA=$(sha_of "$BCLIGRANT_DIR/.unikit.json")
(cd "$BCLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-biome-cli-grants-2.log" 2>&1)
assert_same_sha "$BCLIGRANT_IMPL" "$BCLIGRANT_IMPL_SHA" "biome cli grants: a second update leaves the executor skill byte-identical"
assert_same_sha "$BCLIGRANT_DIR/.unikit.json" "$BCLIGRANT_CFG_SHA" "biome cli grants: ...and the config"
BCLIGRANT_COUNT=$(grep -cF 'Bash(ubiome call *)' "$BCLIGRANT_IMPL" || true)
if [[ "$BCLIGRANT_COUNT" != "1" ]]; then
    echo "Assertion failed: Bash(ubiome call *) appears $BCLIGRANT_COUNT times in $BCLIGRANT_IMPL, expected 1"
    exit 1
fi

# Tamper-refresh: a hand-edited tree of the bridge is rewritten from the package on the next update.
BCLIGRANT_TREE="$BCLIGRANT_DIR/.unikit/system/engine-bridges/unity-biome-cli"
BCLIGRANT_MANIFEST="$BCLIGRANT_DIR/.unikit/system/engine-bridges/BRIDGES.md"
echo "HAND_EDITED" > "$BCLIGRANT_TREE/INDEX.md"
(cd "$BCLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-biome-cli-grants-3.log" 2>&1)
assert_not_contains "$BCLIGRANT_TREE/INDEX.md" 'HAND_EDITED' "biome cli grants: a hand-edited tree of the bridge is refreshed"
assert_contains "$BCLIGRANT_TREE/INDEX.md" '^\| bridge \| unity-biome-cli \|$' "biome cli grants: ...and carries the stamp of its bridge again"

# The command line of Biome is deselected, the other two stay: its tree, its block and every grant go, and it is
# offered again in the section of what was not selected, with its probe.
CONFIG="$BCLIGRANT_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: { 'unity-cli': 'unity', 'unity-biome-mcp': 'unity-biome-mcp' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
(cd "$BCLIGRANT_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-biome-cli-grants-4.log" 2>&1)
assert_not_exists "$BCLIGRANT_TREE" "biome cli grants: the tree of a dropped bridge is removed"
assert_not_contains "$BCLIGRANT_MANIFEST" '^## unity-biome-cli$' "biome cli grants: ...and its block"
assert_contains "$BCLIGRANT_MANIFEST" '^\| unity-biome-cli \| .* \| `ubiome version` \|$' "biome cli grants: ...and it is offered as not selected, with its probe"
for skill_file in "$BCLIGRANT_IMPL" "$BCLIGRANT_PLAN" "$BCLIGRANT_UNIKIT" "$BCLIGRANT_AUDIT"; do
    assert_lacks_text "$skill_file" 'ubiome' "biome cli grants: after deselecting it no ubiome entry survives in $(basename "$(dirname "$skill_file")")"
done
assert_has_text "$BCLIGRANT_IMPL" 'Bash(unity command *)' "biome cli grants: the Unity CLI that stays keeps its grants"
echo "  ✓ biome cli grants: narrow per skill and shell, idempotent, the tree refreshed after a tamper, everything of the bridge removed with it"


# ─────────────────────────────────────────────
# Test 37: the references and routing skills are hash-tracked skills — a tampered file and a missing reference
# file are both restored by update, and a settled project changes nothing
# ─────────────────────────────────────────────
# Both skills ship a references folder, which the non-flat copy delivers whole. A hand edit of the
# SKILL.md and a deleted reference file are the two ways an installed copy drifts; neither may survive.

DOCSTAMP_DIR="$TMPDIR/update-docs-skills-tamper"
mkdir -p "$DOCSTAMP_DIR"
cat > "$DOCSTAMP_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-bridge-route", "unikit-references"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$DOCSTAMP_DIR"
(cd "$DOCSTAMP_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-docs-skills-1.log" 2>&1)

DOCSTAMP_SKILL="$DOCSTAMP_DIR/.claude/skills/unikit-references/SKILL.md"
DOCSTAMP_FORMAT="$DOCSTAMP_DIR/.claude/skills/unikit-references/references/index-format.md"
assert_exists "$DOCSTAMP_SKILL" "references skill: the skill is installed on the first update"
assert_exists "$DOCSTAMP_FORMAT" "references skill: the index format is installed on the first update"
DOCSTAMP_ROUTE="$DOCSTAMP_DIR/.claude/skills/unikit-bridge-route/SKILL.md"
DOCSTAMP_ROUTE_FORMAT="$DOCSTAMP_DIR/.claude/skills/unikit-bridge-route/references/format.md"
assert_exists "$DOCSTAMP_ROUTE" "bridge route skill: the skill is installed on the first update"
assert_exists "$DOCSTAMP_ROUTE_FORMAT" "bridge route skill: the routing file format is installed on the first update"

echo "<!-- tampered -->" >> "$DOCSTAMP_SKILL"
rm -f "$DOCSTAMP_FORMAT"
echo "<!-- tampered -->" >> "$DOCSTAMP_ROUTE"
rm -f "$DOCSTAMP_ROUTE_FORMAT"
(cd "$DOCSTAMP_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-docs-skills-2.log" 2>&1)
assert_not_contains "$DOCSTAMP_SKILL" 'tampered' "references skill: a tampered SKILL.md is reinstalled"
assert_exists "$DOCSTAMP_FORMAT" "references skill: a deleted reference file is back"
assert_not_contains "$DOCSTAMP_ROUTE" 'tampered' "bridge route skill: a tampered SKILL.md is reinstalled"
assert_exists "$DOCSTAMP_ROUTE_FORMAT" "bridge route skill: a deleted reference file is back"

DOCSTAMP_SKILL_SHA=$(sha_of "$DOCSTAMP_SKILL")
DOCSTAMP_FORMAT_SHA=$(sha_of "$DOCSTAMP_FORMAT")
DOCSTAMP_ROUTE_SHA=$(sha_of "$DOCSTAMP_ROUTE")
DOCSTAMP_ROUTE_FORMAT_SHA=$(sha_of "$DOCSTAMP_ROUTE_FORMAT")
DOCSTAMP_CFG_SHA=$(sha_of "$DOCSTAMP_DIR/.unikit.json")
(cd "$DOCSTAMP_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-docs-skills-3.log" 2>&1)
assert_same_sha "$DOCSTAMP_SKILL" "$DOCSTAMP_SKILL_SHA" "references skill: a settled project leaves SKILL.md byte-identical"
assert_same_sha "$DOCSTAMP_FORMAT" "$DOCSTAMP_FORMAT_SHA" "references skill: ...and the reference file"
assert_same_sha "$DOCSTAMP_ROUTE" "$DOCSTAMP_ROUTE_SHA" "bridge route skill: a settled project leaves SKILL.md byte-identical"
assert_same_sha "$DOCSTAMP_ROUTE_FORMAT" "$DOCSTAMP_ROUTE_FORMAT_SHA" "bridge route skill: ...and the reference file"
assert_same_sha "$DOCSTAMP_DIR/.unikit.json" "$DOCSTAMP_CFG_SHA" "references skill: ...and the config"
echo "  ✓ references and bridge route skills: tamper and a missing reference file are recovered, a settled project is untouched"


# ─────────────────────────────────────────────
# Test 38: the order file of the bridges is kept by update, with no skill in between
# ─────────────────────────────────────────────
# Created in package order, left byte-identical when nothing changed, kept as the user edited it, and
# removed when no bridge is selected any more.

BORDER_DIR="$TMPDIR/update-bridge-order"
mkdir -p "$BORDER_DIR"
cat > "$BORDER_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-cli": "unity", "unity-biome-mcp": "unity-biome-mcp" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-references"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$BORDER_DIR"
BORDER_FILE="$BORDER_DIR/.unikit/bridges.yaml"
(cd "$BORDER_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-bridge-order-1.log" 2>&1)
assert_exists "$BORDER_FILE" "bridge order: the first update creates the order file"
assert_contains "$BORDER_FILE" '^order:$' "bridge order: ...as a list under the order key"
assert_contains "$BORDER_FILE" '^  - unity-cli$' "bridge order: ...the CLI is in it"
assert_contains "$BORDER_FILE" '^  - unity-biome-mcp$' "bridge order: ...and so is Biome"
BORDER_CLI_LINE=$(grep -n '^  - unity-cli$' "$BORDER_FILE" | cut -d: -f1)
BORDER_BIO_LINE=$(grep -n '^  - unity-biome-mcp$' "$BORDER_FILE" | cut -d: -f1)
if [[ "$BORDER_CLI_LINE" -ge "$BORDER_BIO_LINE" ]]; then
  echo "Assertion failed: bridge order: the CLI (weight 1) should come before Biome (weight 2) in a new order file"
  cat "$BORDER_FILE"
  exit 1
fi

BORDER_SHA=$(sha_of "$BORDER_FILE")
(cd "$BORDER_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-bridge-order-2.log" 2>&1)
assert_same_sha "$BORDER_FILE" "$BORDER_SHA" "bridge order: a second update leaves the order file byte-identical"

printf 'order:\n  - unity-biome-mcp\n  - unity-cli\n' > "$BORDER_FILE"
BORDER_EDITED_SHA=$(sha_of "$BORDER_FILE")
(cd "$BORDER_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-bridge-order-3.log" 2>&1)
assert_same_sha "$BORDER_FILE" "$BORDER_EDITED_SHA" "bridge order: an order edited by hand is kept by update"

CONFIG="$BORDER_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: {} };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
(cd "$BORDER_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-bridge-order-4.log" 2>&1)
assert_not_exists "$BORDER_FILE" "bridge order: with no bridge selected the order file is removed"
echo "  ✓ bridge order: created in package order, settled runs change nothing, a hand edit is kept, no bridge removes the file"


# ─────────────────────────────────────────────
# Test 39: new rules need consent; previously installed bridge rules follow the lifecycle
# ─────────────────────────────────────────────
# The registry is a fixture with a stack rule per bridge (the Biome one carries two reference files). Installed
# on the first update, left alone afterwards, kept when it was edited, removed when it was not, and brought back
# when the user deleted it while the bridge is still selected.

BRULE_DIR="$TMPDIR/update-bridge-rule"
mkdir -p "$BRULE_DIR"
cat > "$BRULE_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-biome-mcp": "unity-biome-mcp", "unity-cli": "unity" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-references"],
      "installedSubagents": []
    }
  ],
  "rules": { "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } } }
}
EOF
inject_fake_registry "$BRULE_DIR" bridge-rules
BRULE_STACK="$BRULE_DIR/.unikit/memory/code/stack"
BRULE_BIO="$BRULE_STACK/unity-biome-mcp.md"
BRULE_CLI="$BRULE_STACK/unity-cli.md"
BRULE_INDEX="$BRULE_DIR/.unikit/memory/code/RULES_INDEX.md"
brule_update() { (cd "$BRULE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$TMPDIR/update-bridge-rule-$1.log" 2>&1); }
brule_select() {  # <fileId=code ...>: the engine bridges of the project
    CONFIG="$BRULE_DIR/.unikit.json" SELECTED="$1" node -e "
        const fs=require('fs'); const f=process.env.CONFIG;
        const c=JSON.parse(fs.readFileSync(f,'utf8'));
        c.engineBridges = { selected: JSON.parse(process.env.SELECTED) };
        fs.writeFileSync(f, JSON.stringify(c,null,2));
    "
}

brule_update 1
assert_not_exists "$BRULE_BIO" "bridge rule: non-TTY update does not consent to a new rule"
assert_contains "$TMPDIR/update-bridge-rule-1.log" 'need your choice' "bridge rule: non-TTY pending choice is explained"
pushd "$BRULE_DIR" > /dev/null
node "$ROOT_DIR/dist/cli/index.js" rules install unity-biome-mcp unity-cli > /dev/null 2>&1
popd > /dev/null
brule_update seeded
assert_exists "$BRULE_BIO" "bridge rule: update retains the explicitly installed Biome rule"
assert_exists "$BRULE_CLI" "bridge rule: ...and the rule of the CLI bridge"
assert_exists "$BRULE_STACK/references/unity-biome-mcp-notes.md" "bridge rule: ...with its reference files"
assert_exists "$BRULE_STACK/references/unity-biome-mcp-batch.md" "bridge rule: ...both of them"
assert_contains "$BRULE_INDEX" 'unity-biome-mcp' "bridge rule: RULES_INDEX.md lists the installed rule"
BRULE_SOURCE=$(CONFIG="$BRULE_DIR/.unikit.json" node -e "
    const c=JSON.parse(require('fs').readFileSync(process.env.CONFIG,'utf8'));
    const e=c.rules.installed.modules.code.stack.find(x=>x.name==='unity-biome-mcp');
    process.stdout.write(e ? e.source + ':' + (e.installed_hash ? 'hash' : 'nohash') : 'none');
")
if [[ "$BRULE_SOURCE" != "registry:hash" ]]; then
  echo "Assertion failed: bridge rule: the state should hold the Biome rule as a registry rule with its hash, got: $BRULE_SOURCE"
  exit 1
fi

BRULE_SHA=$(sha_of "$BRULE_BIO")
BRULE_CFG_SHA=$(sha_of "$BRULE_DIR/.unikit.json")
brule_update 2
assert_same_sha "$BRULE_BIO" "$BRULE_SHA" "bridge rule: a settled project leaves the rule byte-identical"
assert_same_sha "$BRULE_DIR/.unikit.json" "$BRULE_CFG_SHA" "bridge rule: ...and the config"

# Edited by the user, then the bridge is dropped: the rule stays.
echo "A line the user added." >> "$BRULE_BIO"
BRULE_EDITED_SHA=$(sha_of "$BRULE_BIO")
brule_select '{ "unity-cli": "unity" }'
brule_update 3
assert_exists "$BRULE_BIO" "bridge rule: an edited rule stays when its bridge is dropped"
assert_same_sha "$BRULE_BIO" "$BRULE_EDITED_SHA" "bridge rule: ...unchanged"

# The CLI is dropped instead, Biome is back: the unchanged CLI rule goes, the Biome file stays as it is.
brule_select '{ "unity-biome-mcp": "unity-biome-mcp" }'
brule_update 4
assert_not_exists "$BRULE_CLI" "bridge rule: an unchanged registry rule goes with its bridge"
assert_exists "$BRULE_BIO" "bridge rule: the rule of the bridge that stays is still there"
assert_same_sha "$BRULE_BIO" "$BRULE_EDITED_SHA" "bridge rule: ...and not overwritten"

# Deleted by hand: non-TTY update waits for new consent, even after previous approval.
rm -f "$BRULE_BIO"
brule_update 5
assert_not_exists "$BRULE_BIO" "bridge rule: restoring a deleted rule needs fresh consent"
pushd "$BRULE_DIR" > /dev/null
node "$ROOT_DIR/dist/cli/index.js" rules install unity-biome-mcp > /dev/null 2>&1
popd > /dev/null
assert_exists "$BRULE_BIO" "bridge rule: explicit installation restores the missing rule"
assert_not_contains "$BRULE_BIO" 'A line the user added' "bridge rule: ...from the registry, not from the edited copy"
echo "  ✓ bridge rule: consent required, references delivered, settled unchanged, edited kept, obsolete removed, restoration explicit"

# REQ-011: init / update never create the global settings folder (UNIKIT_GLOBAL_DIR, test-fixtures.sh).
if [[ -e "$UNIKIT_GLOBAL_DIR" ]]; then
  echo "Assertion failed: the global settings folder was created by the CLI: $UNIKIT_GLOBAL_DIR"
  exit 1
fi
echo "  ✓ global settings folder: not created by any run of this script"
echo ""
echo "update smoke tests passed"
