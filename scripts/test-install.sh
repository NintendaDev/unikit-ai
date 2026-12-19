#!/bin/bash
# Smoke tests: validates installation correctness across agents
# Tests: template substitution, Codex rewrite,
#        RULES_INDEX.md format, declined rules preservation,
#        engine templates, engine-specific rules, MCP configuration, backward compat
# Usage: ./scripts/test-install.sh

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
# The dump has to run BEFORE the cleanup: `set -e` aborts on the first failed assertion,
# and the assertion message alone cannot say what the engine-bridges layer contained.
trap 'AIF_EXIT_CODE=$?; if [[ $AIF_EXIT_CODE -ne 0 ]]; then dump_mcp_state "$TMPDIR"; fi; rm -rf "$TMPDIR"' EXIT

# Ensure dist/ is up to date (skipped when a parent runner already built).
ensure_build

# Every name `processTemplate` substitutes, as one ERE alternation — the leak checks below are built
# from it (a name added to the registry is checked here without touching this file).
TEMPLATE_NAMES_ERE="$(template_var_names_ere)"

run_update() {
  local project="$1"
  (cd "$project" && node "$ROOT_DIR/dist/cli/index.js" update > /dev/null 2>&1)
}

# assert_system_tree <project dir> <yes|no> <label>
#
# SV-3 (registry <=> delivered tree): every file init/update wrote under .unikit/system has a registry
# row with the same path, and every row the CLI always delivers has its file. `yes` when the project
# selected an engine MCP server that ships a rules tree, `no` otherwise. The guards that need no
# installed project (SV-1, SV-2, SV-4...SV-8) run from test-skills.sh Part 7f7.
assert_system_tree() {
  local project="$1" engine_tree="$2" label="$3" out
  if ! out=$(node "$ROOT_DIR/scripts/test-system-vars.mjs" --tree "$(normalize_path_for_json "$project")" --engine-tree "$engine_tree" 2>&1); then
    echo "Assertion failed: $label: the delivered .unikit/system tree and the variable registry differ"
    echo "$out"
    exit 1
  fi
  echo "  ✓ $label: $(printf '%s\n' "$out" | { grep -m1 '^Tree check' || true; } | sed 's/^.*: \([0-9][0-9]* files, .*\)$/\1/')"
}

# assert_contains / assert_not_contains / assert_exists / assert_not_exists /
# assert_file_content / seed_rule now live in test-fixtures.sh (sourced above).

# ─────────────────────────────────────────────────────
# Test 1: Template substitution (claude agent)
# ─────────────────────────────────────────────────────

CLAUDE_DIR="$TMPDIR/test-claude"
mkdir -p "$CLAUDE_DIR"

cat > "$CLAUDE_DIR/.unikit.json" << 'EOF'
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
      "installedSkills": ["unikit", "unikit-plan", "unikit-execute", "unikit-evolve",
                          "unikit-explore", "unikit-implement", "unikit-improve", "unikit-memory",
                          "unikit-rules", "unikit-skills-context", "unikit-verify",
                          "unikit-gd-explore", "unikit-gd-balance", "unikit-gd-experiment", "unikit-gd-recon", "unikit-gd-docs",
                          "unikit-gd-flow", "unikit-gd-content", "unikit-gd-verify",
                          "unikit-pr", "unikit-archive"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$CLAUDE_DIR"

# Seed rule files on disk so syncRulesState registers them and regenerates
# RULES_INDEX.md in Phase 3 (test 4 asserts on rule names in the index).
seed_rule "$CLAUDE_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
seed_rule "$CLAUDE_DIR" unity core "$CORE_RULE_UNITY_DESIGN_PRINCIPLES"
seed_rule "$CLAUDE_DIR" unity stack "$STACK_RULE_UNITY_UNITASK"

CLAUDE_UPDATE_OUTPUT="$TMPDIR/claude-update.out"
(cd "$CLAUDE_DIR" && node "$ROOT_DIR/dist/cli/index.js" update > "$CLAUDE_UPDATE_OUTPUT" 2>&1)
assert_not_contains "$CLAUDE_UPDATE_OUTPUT" 'kimi-subagent-models\.toml' \
  "non-Kimi update does not print the Kimi pool hint"

# Subagent files SHOULD be installed for claude (supportsSubagents: true)
assert_exists "$CLAUDE_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent files must be installed for claude"

# Check no template placeholders remain in installed skills
TEMPLATE_HITS=$(grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
  "$CLAUDE_DIR/.claude/skills/" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)

if [[ "$TEMPLATE_HITS" -eq 0 ]]; then
  echo "  ✓ template substitution: no {{...}} placeholders in installed skills"
else
  echo "Assertion failed: found $TEMPLATE_HITS unresolved template placeholders"
  grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
    "$CLAUDE_DIR/.claude/skills/" --include='*.md' | head -5
  exit 1
fi

# The agent-profile variables are substituted too: a `{{agent_…}}` left in an installed skill
# means the name never reached the processTemplate alternation (an unknown name stays as written).
AGENT_VAR_HITS=$(grep -rF '{{agent_' "$CLAUDE_DIR/.claude" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$AGENT_VAR_HITS" -eq 0 ]]; then
  echo "  ✓ template substitution: no {{agent_…}} profile variables left in installed files"
else
  echo "Assertion failed: found $AGENT_VAR_HITS unresolved {{agent_…}} profile variable(s)"
  grep -rF '{{agent_' "$CLAUDE_DIR/.claude" --include='*.md' | cut -c1-160 | head -5
  exit 1
fi

# ─────────────────────────────────────────────────────
# Test 1a-noref: default agents (claude) leave reference invocations verbatim
# ─────────────────────────────────────────────────────
# transformReference is undefined for DefaultTransformer, so references/*.md are
# copied verbatim for claude/cursor/opencode. unikit-plan's
# references/TASK-FORMAT.md must keep `/unikit-implement` — NOT $unikit-
# (codex). A stray DefaultTransformer.transformReference
# would rewrite this and fail the assertion below.
CLAUDE_TASKFORMAT="$CLAUDE_DIR/.claude/skills/unikit-plan/references/TASK-FORMAT.md"
assert_exists "$CLAUDE_TASKFORMAT" "unikit-plan reference must be installed for claude"
assert_contains "$CLAUDE_TASKFORMAT" '/unikit-implement' \
  "claude references must keep /unikit-* verbatim (DefaultTransformer is no-op)"
assert_not_contains "$CLAUDE_TASKFORMAT" '\$unikit-implement' \
  "claude references must NOT be codex-rewritten"
echo "  ✓ claude reference no-op: /unikit-implement kept verbatim in references/"

# ─────────────────────────────────────────────────────
# Test 1b: dev-principles.md installed with substituted vars (system file)
# ─────────────────────────────────────────────────────
PRINCIPLES_PATH="$CLAUDE_DIR/.unikit/system/dev-principles.md"
assert_exists "$PRINCIPLES_PATH" "dev-principles.md created in .unikit/system/"
assert_not_contains "$PRINCIPLES_PATH" '\{\{engine_name\}\}' "no unsubstituted {{engine_name}}"
assert_not_contains "$PRINCIPLES_PATH" '\{\{engine_code_language\}\}' "no unsubstituted {{engine_code_language}}"
assert_not_contains "$PRINCIPLES_PATH" '\{\{engine_bridge_mcp_code\}\}' "no unsubstituted {{engine_bridge_mcp_code}}"
# Verify both engine vars are actually substituted by checking a phrase
# that ONLY exists after substitution (Core Principle 1 reads
# "well-documented C# code adhering to Unity best practices" post-substitution).
assert_contains "$PRINCIPLES_PATH" 'C# code adhering to Unity' \
  "engine_name + engine_code_language substituted in Core Principle 1"

# ─────────────────────────────────────────────────────
# Test 1b-gd: gd-principles core + 6 shards installed as system assets under
# .unikit/system/gamedesign/ (flat copies, no engine vars). After the shard split
# installGamedesignSystemAssets copies every top-level data/gamedesign/*.md verbatim;
# the slim core keeps the always-loaded sections (e.g. Zone Ownership / Anti-patterns)
# while the moved sections (e.g. the Severity Rubric) live in their shards. The
# pre-split FLAT path (.unikit/system/gd-principles.md) must NOT survive on init.
# ─────────────────────────────────────────────────────
GD_SYS_DIR="$CLAUDE_DIR/.unikit/system/gamedesign"
GD_PRINCIPLES_PATH="$GD_SYS_DIR/gd-principles.md"
assert_exists "$GD_PRINCIPLES_PATH" "gd-principles.md (core) created in .unikit/system/gamedesign/"
assert_contains "$GD_PRINCIPLES_PATH" 'Zone Ownership' \
  "gd-principles.md (core) carries the always-loaded Zone Ownership section"
assert_contains "$GD_PRINCIPLES_PATH" 'Anti-patterns' \
  "gd-principles.md (core) carries the Anti-patterns section"
assert_not_contains "$GD_PRINCIPLES_PATH" '\{\{engine_name\}\}' \
  "gd-principles.md (core) has no engine vars (flat copy, unlike dev-principles.md)"
# The pre-split flat path is orphan-deleted by installGamedesignSystemAssets.
assert_not_exists "$CLAUDE_DIR/.unikit/system/gd-principles.md" \
  "pre-split flat .unikit/system/gd-principles.md NOT present on init (core lives under gamedesign/ now)"
# Per-shard delivery (mirror of 1b-dr) — each shard lands under gamedesign/, flat, no vars.
for shard in gd-authoring gd-lifecycle gd-flow-axis gd-content-axis gd-provenance gd-critique; do
  assert_exists "$GD_SYS_DIR/$shard.md" "$shard.md shard created in .unikit/system/gamedesign/"
  assert_not_contains "$GD_SYS_DIR/$shard.md" '\{\{engine_name\}\}' \
    "$shard.md shard has no engine vars (flat copy)"
done
# The Severity Rubric moved out of the slim core into the gd-critique shard.
assert_contains "$GD_SYS_DIR/gd-critique.md" 'Severity Rubric' \
  "gd-critique.md shard carries the shared severity rubric (moved out of the core)"

# ─────────────────────────────────────────────────────
# Test 1b-gen: genre profiles are SELECTIVE, not folder-copied. A bare init has
# an empty config.genres.installed, so installGenreProfiles delivers NOTHING —
# .unikit/system/gamedesign/genres/ is absent or empty. This is the negative
# invariant that distinguishes genres (selective, per-state) from the shards
# (which fold-copy ALL of data/gamedesign/*.md). Real delivery is exercised
# CLI-driven in test-genres-install.sh.
# ─────────────────────────────────────────────────────
GD_GENRES_DIR="$GD_SYS_DIR/genres"
if [[ -d "$GD_GENRES_DIR" ]]; then
  GENRE_FILE_COUNT=$(find "$GD_GENRES_DIR" -name '*.json' | wc -l | tr -d ' ')
  if [[ "$GENRE_FILE_COUNT" == "0" ]]; then
    echo "  ✓ bare init delivers no genre profiles (selective — dir present but empty)"
  else
    echo "Assertion failed: bare init delivered $GENRE_FILE_COUNT genre profile(s) — should be 0 (selective, not bulk)"
    exit 1
  fi
else
  echo "  ✓ bare init delivers no genre profiles (selective — genres dir absent)"
fi

# ─────────────────────────────────────────────────────
# Test 1b-gr: gate-result-contract.md installed as a system asset (flat copy, no vars)
# Engine-agnostic, modeled on installCliContract. unikit-verify + unikit-review read it
# on Bootstrap to emit/recompute the unikit-gate-result block. Must land in .unikit/system/.
# ─────────────────────────────────────────────────────
GATE_CONTRACT_PATH="$CLAUDE_DIR/.unikit/system/gate-result-contract.md"
assert_exists "$GATE_CONTRACT_PATH" "gate-result-contract.md created in .unikit/system/"
assert_contains "$GATE_CONTRACT_PATH" 'unikit-gate-result' \
  "gate-result-contract.md carries the unikit-gate-result fence name"

# ─────────────────────────────────────────────────────
# Test 1b-ur: ultra-plan-read.md installed as a system asset (flat copy, no vars)
# Engine- and agent-agnostic, modeled on installGateResultContract. It is a system asset
# rather than a skill reference because FOUR skills read it (implement/verify/improve/commit)
# and references/ is per-skill — the alternative is four copies, and a copy drifts.
# ─────────────────────────────────────────────────────
ULTRA_READ_PATH="$CLAUDE_DIR/.unikit/system/ultra-plan-read.md"
assert_exists "$ULTRA_READ_PATH" "ultra-plan-read.md created in .unikit/system/"
assert_contains "$ULTRA_READ_PATH" 'unikit:plan-mode:ultra' \
  "ultra-plan-read.md carries the bundle marker it tells consumers to look for"

# ─────────────────────────────────────────────────────
# Test 1b-rl: research-link.md installed as a system asset (flat copy, no vars)
# Engine- and agent-agnostic, modeled on installUltraPlanReadContract. Read by
# plan/improve/implement/verify when a plan links a research. This project is set up
# through run_update (see below), so this is update-path coverage; the init.ts call
# site is covered by SA-1 (scripts/test-skills.sh) instead.
# ─────────────────────────────────────────────────────
RESEARCH_LINK_PATH="$CLAUDE_DIR/.unikit/system/research-link.md"
assert_exists "$RESEARCH_LINK_PATH" "research-link.md created in .unikit/system/"
assert_contains "$RESEARCH_LINK_PATH" 'unikit:active-summary:start' \
  "research-link.md carries the region marker it tells readers to hash between"
assert_contains "$RESEARCH_LINK_PATH" 'WARN \[research-drift\]' \
  "research-link.md carries the canonical WARN [research-drift] label"
assert_not_contains "$RESEARCH_LINK_PATH" '\{\{' \
  "research-link.md is a flat copy — no unresolved {{vars}}"
assert_contains "$RESEARCH_LINK_PATH" 'archive/researches' \
  "research-link.md carries the archive resolution — a linked research is found there too"

# ─────────────────────────────────────────────────────
# Test 1b-rh: research-hash.mjs installed as a system asset and runnable where it lands.
# A flat .mjs with no package.json next to it; running the installed copy is what proves it,
# so the digest is asserted, not just the file. Expected digest: scripts/test-research-hash.mjs.
# ─────────────────────────────────────────────────────
RESEARCH_HASH_PATH="$CLAUDE_DIR/.unikit/system/research-hash.mjs"
assert_exists "$RESEARCH_HASH_PATH" "research-hash.mjs created in .unikit/system/"
assert_not_contains "$RESEARCH_HASH_PATH" '\{\{' \
  "research-hash.mjs is a flat copy — no unresolved {{vars}}"
RESEARCH_HASH_FIXTURE="$ROOT_DIR/scripts/test-fixtures/research-indexes/project/2026-10-02_unicode/RESEARCH.md"
# `|| true`: a failing script must reach the message below, not abort the suite under set -e.
RESEARCH_HASH_DIGEST="$(node "$RESEARCH_HASH_PATH" "$RESEARCH_HASH_FIXTURE" || true)"
if [[ "$RESEARCH_HASH_DIGEST" != "ab542cb16b4c0712cddda2a4eae1ca6fceceb6011be8b6aeb21212a0b2966167" ]]; then
  echo "Assertion failed: the installed research-hash.mjs printed '$RESEARCH_HASH_DIGEST' for the unicode fixture"
  exit 1
fi
echo "  ✓ the installed research-hash.mjs prints the expected digest of a real research"

# ─────────────────────────────────────────────────────
# Test 1b-th: tree-hash.mjs installed as a system asset and runnable where it lands.
# A flat .mjs with no package.json next to it; running the installed copy in a real repository is what
# proves it, so the digest is asserted, not just the file. Expected digest: scripts/test-tree-hash.mjs.
# ─────────────────────────────────────────────────────
TREE_HASH_PATH="$CLAUDE_DIR/.unikit/system/tree-hash.mjs"
assert_exists "$TREE_HASH_PATH" "tree-hash.mjs created in .unikit/system/"
assert_not_contains "$TREE_HASH_PATH" '\{\{' \
  "tree-hash.mjs is a flat copy — no unresolved {{vars}}"
TREE_HASH_REPO="$TMPDIR/tree-hash-repo"
mkdir -p "$TREE_HASH_REPO"
printf 'a\n' > "$TREE_HASH_REPO/a.cs"
# No system or user configuration and no GIT_DEFAULT_HASH: another object format would be another digest.
TREE_HASH_GITCONFIG="$TMPDIR/tree-hash-gitconfig"
: > "$TREE_HASH_GITCONFIG"
TREE_HASH_GIT=(env -u GIT_DEFAULT_HASH GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$TREE_HASH_GITCONFIG" git -C "$TREE_HASH_REPO")
"${TREE_HASH_GIT[@]}" init -q .
"${TREE_HASH_GIT[@]}" config core.autocrlf false
"${TREE_HASH_GIT[@]}" add -A
"${TREE_HASH_GIT[@]}" -c user.email=test@example.invalid -c user.name=test commit -qm init
# `|| true`: a failing script must reach the message below, not abort the suite under set -e.
TREE_HASH_DIGEST="$(cd "$TREE_HASH_REPO" && env -u GIT_DEFAULT_HASH GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL="$TREE_HASH_GITCONFIG" node "$TREE_HASH_PATH" || true)"
if [[ "$TREE_HASH_DIGEST" != "8a9e8c1d0f074c629503f74ae7dfefcbb0a733fbbe08e5e259aabd523d402939" ]]; then
  echo "Assertion failed: the installed tree-hash.mjs printed '$TREE_HASH_DIGEST' for a one-file repository"
  exit 1
fi
echo "  ✓ the installed tree-hash.mjs prints the expected digest of a real repository"

# ─────────────────────────────────────────────────────
# Test 1b-pb: plan-boundaries.md installed as a system asset (flat copy, no vars)
# Read by verify/implement/commit/pr to compute the same plan start, module boundary and
# push target. Update-path coverage like 1b-rl above; the init.ts call site is SA-1's job.
# assert_contains is grep -E: the [plan-range] tag is escaped, or it reads as a class.
# ─────────────────────────────────────────────────────
PLAN_BOUNDARIES_PATH="$CLAUDE_DIR/.unikit/system/plan-boundaries.md"
assert_exists "$PLAN_BOUNDARIES_PATH" "plan-boundaries.md created in .unikit/system/"
assert_contains "$PLAN_BOUNDARIES_PATH" '^## Plan start$' \
  "plan-boundaries.md carries the ## Plan start section its readers name"
assert_contains "$PLAN_BOUNDARIES_PATH" '^## Push target$' \
  "plan-boundaries.md carries the ## Push target section its readers name"
assert_contains "$PLAN_BOUNDARIES_PATH" 'WARN \[plan-range\]' \
  "plan-boundaries.md carries the canonical WARN [plan-range] label"
assert_not_contains "$PLAN_BOUNDARIES_PATH" '\{\{' \
  "plan-boundaries.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-ma: merge-analysis.md installed as a system asset (flat copy, no vars)
# Read by explore (merge mode) and plan (merge plan) to run the same analysis of a merge.
# Update-path coverage like 1b-pb above; the init.ts call site is SA-1's job.
# assert_contains is grep -E: the [merge] tag is escaped, or it reads as a class.
# ─────────────────────────────────────────────────────
MERGE_ANALYSIS_PATH="$CLAUDE_DIR/.unikit/system/merge-analysis.md"
assert_exists "$MERGE_ANALYSIS_PATH" "merge-analysis.md created in .unikit/system/"
assert_contains "$MERGE_ANALYSIS_PATH" '^## Start state$' \
  "merge-analysis.md carries the ## Start state section its readers name"
assert_contains "$MERGE_ANALYSIS_PATH" '^## Predict the result$' \
  "merge-analysis.md carries the ## Predict the result section its readers name"
assert_contains "$MERGE_ANALYSIS_PATH" 'INFO \[merge\]' \
  "merge-analysis.md carries the canonical INFO [merge] label"
assert_not_contains "$MERGE_ANALYSIS_PATH" '\{\{' \
  "merge-analysis.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-bh: balance-handback.md installed as a system asset (flat copy, no vars)
# Read by plan, implement and verify (code group) and unikit-gd-balance (game-design group);
# a system asset because neither group's skill directory is guaranteed to be installed.
# ─────────────────────────────────────────────────────
BALANCE_HANDBACK_PATH="$CLAUDE_DIR/.unikit/system/balance-handback.md"
assert_exists "$BALANCE_HANDBACK_PATH" "balance-handback.md created in .unikit/system/"
assert_contains "$BALANCE_HANDBACK_PATH" '^## Header$' \
  "balance-handback.md carries its header section"
assert_not_contains "$BALANCE_HANDBACK_PATH" '\{\{' \
  "balance-handback.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-pp: prototype-profile.md installed as a system asset (flat copy, no vars)
# Read by the executors, verifiers, reviewers and committers of a plan built from experiment
# cards (a manifest with ## Experiment Context). Update-path coverage like 1b-bh above; the
# init.ts call site is SA-1's job. assert_contains is grep -E: the [prototype] tag is escaped.
# ─────────────────────────────────────────────────────
PROTOTYPE_PROFILE_PATH="$CLAUDE_DIR/.unikit/system/prototype-profile.md"
assert_exists "$PROTOTYPE_PROFILE_PATH" "prototype-profile.md created in .unikit/system/"
assert_contains "$PROTOTYPE_PROFILE_PATH" '^## Role: execution$' \
  "prototype-profile.md carries the ## Role: execution section its readers name"
assert_contains "$PROTOTYPE_PROFILE_PATH" '^## Branch and base$' \
  "prototype-profile.md carries the ## Branch and base section its readers name"
assert_contains "$PROTOTYPE_PROFILE_PATH" 'WARN \[prototype\]' \
  "prototype-profile.md carries the canonical WARN [prototype] label"
assert_not_contains "$PROTOTYPE_PROFILE_PATH" '\{\{' \
  "prototype-profile.md is a flat copy — no unresolved {{vars}}"

# Test 1b-tw: test-run-width.md installed as a system asset (flat copy, no vars)
# Read by every skill that runs tests; a system asset so that it reaches a project whichever skills the wizard
# installed. Update-path coverage like 1b-pp; the init.ts call site is SA-1's job.
TRW_PATH="$CLAUDE_DIR/.unikit/system/test-run-width.md"
assert_exists "$TRW_PATH" "test-run-width.md created in .unikit/system/"
assert_contains "$TRW_PATH" '^## Run width$' "test-run-width.md carries the run width"
assert_contains "$TRW_PATH" '^### Unsaved editor state$' "test-run-width.md carries the rule for unsaved editor state"
if grep -qF '{{' "$TRW_PATH"; then
  echo "Assertion failed: test-run-width.md is a flat copy, it must hold no unresolved {{vars}}"
  exit 1
fi

# ─────────────────────────────────────────────────────
# Test 1b-sa: subagent-arguments.md installed as a system asset (flat copy, no vars)
# Read before the first subagent launch of a run by the skills that carry its pointer and by the two coordinators;
# a system asset so that it reaches a project whichever skills the wizard installed. Update-path
# coverage like 1b-pp above; the init.ts call site is SA-1's job. assert_contains is grep -E:
# the [delegation] tag is escaped.
# ─────────────────────────────────────────────────────
SUBAGENT_ARGS_PATH="$CLAUDE_DIR/.unikit/system/subagent-arguments.md"
assert_exists "$SUBAGENT_ARGS_PATH" "subagent-arguments.md created in .unikit/system/"
assert_contains "$SUBAGENT_ARGS_PATH" '^## The two arguments, settled separately$' \
  "subagent-arguments.md carries the section that settles the model and the effort"
assert_contains "$SUBAGENT_ARGS_PATH" '^## Filling the slots$' \
  "subagent-arguments.md carries the section that says how the slots of a call head are filled"
assert_contains "$SUBAGENT_ARGS_PATH" 'WARN \[delegation\] effort' \
  "subagent-arguments.md carries the canonical WARN [delegation] effort label"
assert_not_contains "$SUBAGENT_ARGS_PATH" '\{\{' \
  "subagent-arguments.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-km: the Kimi-only template is absent from other agents' projects
# ─────────────────────────────────────────────────────
KIMI_SUBAGENT_MODELS_PATH="$CLAUDE_DIR/.kimi-code/kimi-subagent-models.toml"
KIMI_SUBAGENT_MODELS_LEGACY_PATH="$CLAUDE_DIR/.unikit/system/kimi-subagent-models.toml"
assert_not_exists "$KIMI_SUBAGENT_MODELS_PATH" "kimi-subagent-models.toml not created for a non-Kimi project"
assert_not_exists "$KIMI_SUBAGENT_MODELS_LEGACY_PATH" "kimi-subagent-models.toml has no legacy system-asset copy"
KIMI_SUBAGENT_MODELS_SOURCE_SHA=$(sha_of "$ROOT_DIR/data/kimi-subagent-models.toml")

# ─────────────────────────────────────────────────────
# Test 1b-sr: subagent-roles.md installed as a system asset (flat copy, no vars)
# Read with subagent-arguments.md before the first subagent launch of a run; a system asset so that it
# reaches a project whichever skills the wizard installed. Update-path coverage like 1b-sa above; the init.ts
# call site is SA-1's job.
# ─────────────────────────────────────────────────────
SUBAGENT_ROLES_PATH="$CLAUDE_DIR/.unikit/system/subagent-roles.md"
assert_exists "$SUBAGENT_ROLES_PATH" "subagent-roles.md created in .unikit/system/"
assert_contains "$SUBAGENT_ROLES_PATH" '^## The three roles$' \
  "subagent-roles.md carries the section that defines the roles"
assert_contains "$SUBAGENT_ROLES_PATH" '^## The table decides$' \
  "subagent-roles.md carries the table section"
assert_contains "$SUBAGENT_ROLES_PATH" '\| executor \|' \
  "subagent-roles.md carries the executor role in a table row"
assert_not_contains "$SUBAGENT_ROLES_PATH" '\{\{' \
  "subagent-roles.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-uq: user-questions.md installed as a system asset (flat copy, no vars)
# Read before the first question by the skills that carry its pointer; a system asset so that it reaches
# a project whichever skills the wizard installed. Update-path coverage is test-update.sh 30u; the init.ts
# call site is SA-1's job. assert_contains is grep -E: the [questions] tag is escaped.
# ─────────────────────────────────────────────────────
USER_QUESTIONS_PATH="$CLAUDE_DIR/.unikit/system/user-questions.md"
assert_exists "$USER_QUESTIONS_PATH" "user-questions.md created in .unikit/system/"
assert_contains "$USER_QUESTIONS_PATH" '^## How to ask$' \
  "user-questions.md carries the section that says how a question is asked"
assert_contains "$USER_QUESTIONS_PATH" '^## A question with no fixed answers$' \
  "user-questions.md carries the section on a question answered in words"
assert_contains "$USER_QUESTIONS_PATH" 'WARN \[questions\] no question tool' \
  "user-questions.md carries the canonical WARN [questions] label of the text tier"
assert_not_contains "$USER_QUESTIONS_PATH" '\{\{' \
  "user-questions.md is a flat copy — no unresolved {{vars}}"

# ─────────────────────────────────────────────────────
# Test 1b-cfr: config-read.md installed as a system asset (flat copy, no vars)
# How a skill reads a setting (`unikit-ai config get`); every skill carries the **Config reads.** pointer to it.
# A byte-equal copy of data/config-read.md. Update-path coverage is test-update.sh 30cfr; the init.ts call site
# is SA-1's job.
# ─────────────────────────────────────────────────────
CONFIG_READ_PATH="$CLAUDE_DIR/.unikit/system/config-read.md"
assert_exists "$CONFIG_READ_PATH" "config-read.md created in .unikit/system/"
if ! cmp -s "$CONFIG_READ_PATH" "$ROOT_DIR/data/config-read.md"; then
  echo "Assertion failed: .unikit/system/config-read.md differs from data/config-read.md (must be a flat copy)"
  exit 1
fi
echo "  ✓ config-read.md is a byte-equal flat copy of data/config-read.md"

# ─────────────────────────────────────────────────────
# Test 1b-mcp: the engine-bridge layer, EMPTY branch — this fixture selects zero
# bridges (engineBridges.selected = {}), so nothing contributes a tree or a
# BRIDGES.md and the directory must NOT be created. installEngineBridges treats an
# empty set as a normal path, not a warning.
# The populated branches are Tests 13b, 13c and 15 below.
# ─────────────────────────────────────────────────────
assert_not_exists "$CLAUDE_DIR/.unikit/system/engine-bridges" \
  "engine-bridges dir NOT created when no bridge is selected (empty branch)"
assert_not_exists "$CLAUDE_DIR/.unikit/system/engine-mcp" \
  "the 2.x engine-mcp dir is not created either"

# ─────────────────────────────────────────────────────
# Test 1b-dr: design-read.md installed as a system asset under .unikit/system/gamedesign/
# (flat copy, no engine vars — installGamedesignSystemAssets copies it alongside the
# gd-principles core + shards). The extracted mode references + plan design-context.md
# travel with their skills (non-flat copyDirectory).
# ─────────────────────────────────────────────────────
DESIGN_READ_PATH="$CLAUDE_DIR/.unikit/system/gamedesign/design-read.md"
assert_exists "$DESIGN_READ_PATH" "design-read.md created in .unikit/system/gamedesign/"
assert_contains "$DESIGN_READ_PATH" 'intent decides the door' \
  "design-read.md carries the flow-first resolution rule"
assert_not_contains "$DESIGN_READ_PATH" '\{\{engine_name\}\}' \
  "design-read.md has no engine vars (flat copy, like gd-principles.md)"
# unikit-plan is in this fixture's installedSkills; its extracted mode references +
# design-context.md travel with it (non-flat copyDirectory). unikit-gd-spec is NOT in
# this fixture, so its mode references are not asserted here.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/mode-fast.md" \
  "unikit-plan mode reference (mode-fast.md) installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/design-context.md" \
  "unikit-plan design-context.md reference installed"
# unikit-explore is in this fixture too: its merge-research.md is read only on a merge request,
# so no content guard sees a missing delivery — this assertion is the one that does.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-explore/references/merge-research.md" \
  "unikit-explore merge-research.md reference installed"
# The index render (Step 4 of every save) is a reference; unikit-archive reads it too, so a
# missing delivery would silently skip the re-render in both skills.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-explore/references/index-render.md" \
  "unikit-explore index-render.md reference installed"
assert_not_exists "$CLAUDE_DIR/.claude/skills/unikit-explore/references/index-summary-cache.md" \
  "the retired research index cache reference is not installed"
assert_contains "$CLAUDE_DIR/.claude/skills/unikit-explore/references/index-render.md" 'unikit:research-index:2' \
  "installed index-render carries the compact index format"
assert_not_contains "$RESEARCH_LINK_PATH" '## Reading an index' \
  "installed research-link carries no index rules — a reader needs the table, not the contract"
for index_ref in "$CLAUDE_DIR/.claude/skills/unikit-explore/references/index-render.md" \
  "$CLAUDE_DIR/.claude/skills/unikit-archive/references/researches.md"; do
  assert_not_contains "$index_ref" '\{\{[a-z_]+\}\}' "installed index reference has no unresolved variables"
done
# unikit-archive keeps its plan protocol in a reference (SKILL.md is the router); it is read
# only when plans are archived, so no content guard sees a missing delivery.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-archive/references/plans.md" \
  "unikit-archive plans.md reference installed (the plan protocol)"
# Same for the planner: merge-plan.md is read only on a merge request.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/merge-plan.md" \
  "unikit-plan merge-plan.md reference installed"
# The branch files of the balance checkpoint plans are read only on their branch; a content test
# cannot see a missing delivery, so the files are asserted here.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/balance-plan.md" \
  "unikit-plan balance-plan.md reference installed"
# The experiment plan without cards reads experiment-source.md only on an experiment request; the
# same reasoning applies — a content test cannot see a file that was never delivered.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/experiment-source.md" \
  "unikit-plan experiment-source.md reference installed"
# The references of an experiment card (the Based on list) are read by the planner only when a card names a
# document, so a content test cannot see a missing delivery of the file.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/experiment-references.md" \
  "unikit-plan experiment-references.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-implement/references/balance-measure.md" \
  "unikit-implement balance-measure.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-verify/references/balance-checks.md" \
  "unikit-verify balance-checks.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-improve/references/balance-sync.md" \
  "unikit-improve balance-sync.md reference installed"

# ─────────────────────────────────────────────────────
# Test 1b-brownfield: the two new brownfield/export skills (unikit-gd-recon,
# unikit-gd-docs) deliver on init — both are in this fixture's installedSkills.
# unikit-gd-recon's shared references/code-recon.md travels with it via the non-flat
# copyDirectory (no shard-cycle wiring needed). No hardcoded skill counter exists in
# these smokes (skills are auto-discovered by glob), so nothing else to bump.
# ─────────────────────────────────────────────────────
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-recon/SKILL.md" \
  "unikit-gd-recon SKILL.md installed (brownfield cold-start recon)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-recon/references/code-recon.md" \
  "unikit-gd-recon shared code-recon.md engine travels under references/ (non-flat copyDirectory)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-docs/SKILL.md" \
  "unikit-gd-docs SKILL.md installed (GDD → docs/design render)"
# The gate reference is read only at the moment a research is saved, so a content test
# cannot see a missing delivery — the existence of the file is asserted here.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-explore/references/coherence-gate.md" \
  "unikit-gd-explore coherence-gate.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-explore/references/ultra-research.md" \
  "unikit-gd-explore ultra-research.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-explore/references/experiment-lens.md" \
  "unikit-gd-explore experiment-lens.md reference installed (the experiment design lens)"
# The balance skill's branches are read only by intent, so a content test cannot see a missing
# delivery of a reference — the files are asserted here.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-balance/SKILL.md" \
  "unikit-gd-balance SKILL.md installed (balance partner)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-balance/references/mode-ingest.md" \
  "unikit-gd-balance mode-ingest.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-balance/references/investigation.md" \
  "unikit-gd-balance investigation.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-balance/references/template-checkpoints.md" \
  "unikit-gd-balance template-checkpoints.md reference installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-balance/references/experiment-route.md" \
  "unikit-gd-balance experiment-route.md reference installed (the experiment route)"
# The experiment skill's branches are read only by intent, so a content test cannot see a missing
# delivery of a reference — all fourteen files are asserted here.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-experiment/SKILL.md" \
  "unikit-gd-experiment SKILL.md installed (experiment partner)"
for exp_ref in mode-discover mode-specify mode-evaluate mode-manage template-experiment card-draft-view storage-and-index context-and-research planning-handoff balance-link lookup from-research mode-think design-notes; do
  assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-experiment/references/${exp_ref}.md" \
    "unikit-gd-experiment ${exp_ref}.md reference installed"
done

# ─────────────────────────────────────────────────────
# Test 1b-gd-refs: the context-cost refactor extracted per-mode bodies + axis-checks
# into NEW references/ subdirs for the zone/verify skills (gd-flow, gd-content,
# gd-verify previously had none). The non-flat copyDirectory delivers them with the
# skill — assert ≥1 extracted reference per new-dir skill (else a silent delivery
# regression; the SKILL switches point at these files via {{skills_dir}}/.../references/).
# ─────────────────────────────────────────────────────
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-flow/references/mode-author.md" \
  "unikit-gd-flow extracted mode reference (mode-author.md) travels under references/ (non-flat copyDirectory)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-content/references/mode-author.md" \
  "unikit-gd-content extracted mode reference (mode-author.md) travels under references/ (non-flat copyDirectory)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-gd-verify/references/axis-checks.md" \
  "unikit-gd-verify extracted axis-checks.md travels under references/ (non-flat copyDirectory)"

# ─────────────────────────────────────────────────────
# Test 1b-sv: SV-3 — everything the first install wrote under .unikit/system is a registry row
# (and the other way round), with no engine MCP server selected, so no rules tree.
# ─────────────────────────────────────────────────────
assert_system_tree "$CLAUDE_DIR" no "system tree matches the variable registry (first install, no engine MCP tree)"

# ─────────────────────────────────────────────────────
# Test 1c: supportsSubagents:false skip-path
# Even when a subagent is explicitly listed in installedSubagents,
# agents with supportsSubagents:false must not materialize the file on disk.
# ─────────────────────────────────────────────────────

NOSUB_DIR="$TMPDIR/test-nosub"
mkdir -p "$NOSUB_DIR"

cat > "$NOSUB_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$NOSUB_DIR"

seed_rule "$NOSUB_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$NOSUB_DIR"

assert_exists "$NOSUB_DIR/.codex/skills/unikit/SKILL.md" \
  "codex must have unikit skill installed (sanity)"
assert_not_exists "$NOSUB_DIR/.codex/agents/unikit-architecture-sidecar.md" \
  "listed subagent must NOT be installed for supportsSubagents:false agent (codex)"

echo "  ✓ subagent skip-path: listed subagent not written for supportsSubagents:false agent"

# ─────────────────────────────────────────────────────
# Test 3: Codex invocation rewrite
# ─────────────────────────────────────────────────────

CODEX_DIR="$TMPDIR/test-codex"
mkdir -p "$CODEX_DIR"

cat > "$CODEX_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-execute",
                          "unikit-implement", "unikit-explore", "unikit-fix"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$CODEX_DIR"

seed_rule "$CODEX_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$CODEX_DIR"

# No /unikit- invocations should remain in SKILL.md files (rewritten to $unikit-)
# SKILL.md is checked here; reference .md files are rewritten too (T3) and
# checked separately below — they are no longer copied verbatim.
# Exclude frontmatter name: field, package name unikit-ai, and .unikit/ paths
SLASH_INVOCATIONS=$(find "$CODEX_DIR/.codex/skills/" -name 'SKILL.md' -exec \
  grep -lE '(^|[[:space:]`"(>])/unikit-' {} \; 2>/dev/null \
  | while read -r f; do
      grep -E '(^|[[:space:]`"(>])/unikit-' "$f" \
        | grep -v '^name:' \
        | grep -v 'unikit-ai' \
        | grep -v '\.unikit/'
    done | wc -l | tr -d ' ' || true)

# $unikit- invocations should exist in SKILL.md files
DOLLAR_INVOCATIONS=$(find "$CODEX_DIR/.codex/skills/" -name 'SKILL.md' -exec \
  grep -c '\$unikit-' {} \; 2>/dev/null \
  | awk '{s+=$1} END{print s+0}' || true)

if [[ "$SLASH_INVOCATIONS" -eq 0 && "$DOLLAR_INVOCATIONS" -gt 0 ]]; then
  echo "  ✓ codex invocation rewrite: /unikit-* → \$unikit-* ($DOLLAR_INVOCATIONS rewrites)"
else
  echo "Assertion failed: codex rewrite"
  echo "  Remaining /unikit- invocations: $SLASH_INVOCATIONS (expected 0)"
  echo "  Found \$unikit- invocations: $DOLLAR_INVOCATIONS (expected > 0)"
  if [[ "$SLASH_INVOCATIONS" -gt 0 ]]; then
    echo "  --- remaining /unikit- ---"
    grep -rE '(^|[[:space:]`"(>])/unikit-' "$CODEX_DIR/.codex/skills/" --include='*.md' \
      | grep -v '^[^:]*:name:' | grep -v 'unikit-ai' | grep -v '\.unikit/' | head -5
    echo "  ---"
  fi
  exit 1
fi

# No agent keeps a 'Subagent Delegation' block any more: Codex starts subagents on its own
# (probes of 2026-10-06), and the generic no-leak sweep across all agents runs at the end of this script.
assert_not_contains "$CODEX_DIR/.codex/skills/unikit/SKILL.md" \
  "Subagent Delegation" "codex install: no 'Subagent Delegation' block (Codex needs none)"

# Reference .md files must ALSO have their invocations rewritten (T3): the
# installer runs transformReference over references/*.md, not just SKILL.md.
# Fixture coverage: unikit-plan ships references/TASK-FORMAT.md with a
# `/unikit-implement` invocation; unikit ships references/LANGUAGE_RULES_TEMPLATE.md
# with `/unikit-memory`. Non-.md references (e.g. config-template.yaml) stay
# verbatim by design — excluded here via `-name '*.md'`.
CODEX_REF_SLASH=$(find "$CODEX_DIR/.codex/skills/" -path '*/references/*' -name '*.md' -exec \
  grep -lE '(^|[[:space:]`"(>])/unikit-' {} \; 2>/dev/null \
  | while read -r f; do
      grep -E '(^|[[:space:]`"(>])/unikit-' "$f" \
        | grep -v '^name:' \
        | grep -v 'unikit-ai' \
        | grep -v '\.unikit/'
    done | wc -l | tr -d ' ' || true)

CODEX_REF_DOLLAR=$(find "$CODEX_DIR/.codex/skills/" -path '*/references/*' -name '*.md' -exec \
  grep -c '\$unikit-' {} \; 2>/dev/null \
  | awk '{s+=$1} END{print s+0}' || true)

if [[ "$CODEX_REF_SLASH" -eq 0 && "$CODEX_REF_DOLLAR" -gt 0 ]]; then
  echo "  ✓ codex reference rewrite: /unikit-* → \$unikit-* in references/ ($CODEX_REF_DOLLAR rewrites)"
else
  echo "Assertion failed: codex reference rewrite"
  echo "  Remaining /unikit- in references: $CODEX_REF_SLASH (expected 0)"
  echo "  Found \$unikit- in references: $CODEX_REF_DOLLAR (expected > 0)"
  if [[ "$CODEX_REF_SLASH" -gt 0 ]]; then
    echo "  --- remaining /unikit- in references ---"
    find "$CODEX_DIR/.codex/skills/" -path '*/references/*' -name '*.md' -exec \
      grep -HE '(^|[[:space:]`"(>])/unikit-' {} \; \
      | grep -v ':name:' | grep -v 'unikit-ai' | grep -v '\.unikit/' | head -5
    echo "  ---"
  fi
  exit 1
fi

# A `{{skills_dir}}/unikit-…` path is a file path, not an invocation: the rewrite runs
# before the variable is substituted, so only the closing `}` keeps it out of the match.
# The damaged form is `.codex/skills$unikit-…`; the positive anchor is the path that
# unikit-fix names in its test-run line.
CODEX_PATH_DAMAGE=$(grep -rE 'skills\$unikit-' "$CODEX_DIR/.codex/skills/" --include='*.md' 2>/dev/null \
  | wc -l | tr -d ' ' || true)
if [[ "$CODEX_PATH_DAMAGE" -ne 0 ]]; then
  echo "Assertion failed: codex install: a skills path was rewritten as an invocation"
  echo "  Damaged paths (skills\$unikit-): $CODEX_PATH_DAMAGE (expected 0)"
  grep -rE 'skills\$unikit-' "$CODEX_DIR/.codex/skills/" --include='*.md' | head -5
  exit 1
fi
assert_contains "$CODEX_DIR/.codex/skills/unikit-execute/SKILL.md" \
  '\.codex/skills/unikit-plan/references/TASK-FORMAT\.md' \
  "codex install: the skills path in unikit-execute must reach the installed file intact"
echo "  ✓ codex install: {{skills_dir}}/unikit-… paths survive the invocation rewrite"

# Codex's agent call takes no type: no installed skill names one, and every call carries its own
# spawn arguments (profile spawnArgs) instead; a recon call says it only reads
CODEX_TYPE_HITS=$(grep -rn 'subagent_type' "$CODEX_DIR/.codex/skills" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$CODEX_TYPE_HITS" -ne 0 ]]; then
  echo "Assertion failed: codex skills still name a subagent type in $CODEX_TYPE_HITS place(s)"
  grep -rn 'subagent_type' "$CODEX_DIR/.codex/skills" --include='*.md' | cut -c1-160 | head -5
  exit 1
fi
assert_contains "$CODEX_DIR/.codex/skills/unikit-fix/SKILL.md" 'fork_turns: "none", task_name: ' \
  "codex install: every agent call carries fork_turns and a task name"
assert_contains "$CODEX_DIR/.codex/skills/unikit-fix/SKILL.md" 'prompt: "<focused question> You are read-only: edit and write nothing\."' \
  "codex install: recon-agent says in words that it only reads"
assert_contains "$CODEX_DIR/.codex/skills/unikit-fix/SKILL.md" 'Read \.codex/skills/unikit-execute/SKILL\.md in full before you do anything else' \
  "codex install: develop-agent reads the execute skill file"
echo "  ✓ codex install: no subagent type, fork_turns none and a task name on every call, recon read-only"

# ─────────────────────────────────────────────────────
# Test 3b: Qwen — skill text installed as written (no invocation rewrite)
# ─────────────────────────────────────────────────────

QWEN_DIR="$TMPDIR/test-qwen"
mkdir -p "$QWEN_DIR"

cat > "$QWEN_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "qwen",
      "skillsDir": ".qwen/skills",
      "subagentsDir": ".qwen/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-execute",
                          "unikit-implement", "unikit-explore", "unikit-fix"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$QWEN_DIR"

seed_rule "$QWEN_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$QWEN_DIR"

# Qwen Code starts a skill as /<name>: the text is installed as written, nothing is rewritten.
# SKILL.md: raw /unikit- invocations remain (frontmatter name:, the package name unikit-ai and
# .unikit/ paths are not invocations) and no "/skills unikit" form exists anywhere — the retired rewrite turned the bare /unikit into it too.
QWEN_RAW_SLASH=$(find "$QWEN_DIR/.qwen/skills/" -name 'SKILL.md' -exec \
  grep -lE '(^|[[:space:]`"(>])/unikit-' {} \; 2>/dev/null \
  | while read -r f; do
      grep -E '(^|[[:space:]`"(>])/unikit-' "$f" \
        | grep -v '^name:' \
        | grep -v 'unikit-ai' \
        | grep -v '\.unikit/'
    done | wc -l | tr -d ' ' || true)
QWEN_SKILLS_FORM=$(grep -rF '/skills unikit' "$QWEN_DIR/.qwen/skills/" --include='*.md' 2>/dev/null \
  | wc -l | tr -d ' ' || true)
if [[ "$QWEN_RAW_SLASH" -gt 0 && "$QWEN_SKILLS_FORM" -eq 0 ]]; then
  echo "  ✓ qwen install: /unikit-* left as written ($QWEN_RAW_SLASH invocations in SKILL.md), no /skills unikit form"
else
  echo "Assertion failed: qwen invocation text"
  echo "  /unikit- invocations left in SKILL.md: $QWEN_RAW_SLASH (expected > 0)"
  echo "  /skills unikit occurrences: $QWEN_SKILLS_FORM (expected 0)"
  grep -rnF '/skills unikit' "$QWEN_DIR/.qwen/skills/" --include='*.md' | head -5
  exit 1
fi

# References are installed as written too.
QWEN_REF_RAW_SLASH=$(find "$QWEN_DIR/.qwen/skills/" -path '*/references/*' -name '*.md' -exec \
  grep -lE '(^|[[:space:]`"(>])/unikit-' {} \; 2>/dev/null \
  | while read -r f; do
      grep -E '(^|[[:space:]`"(>])/unikit-' "$f" \
        | grep -v '^name:' \
        | grep -v 'unikit-ai' \
        | grep -v '\.unikit/'
    done | wc -l | tr -d ' ' || true)
if [[ "$QWEN_REF_RAW_SLASH" -gt 0 ]]; then
  echo "  ✓ qwen reference text: /unikit-* left as written in references/ ($QWEN_REF_RAW_SLASH invocations)"
else
  echo "Assertion failed: qwen references carry no /unikit- invocation (expected > 0 — the files are installed as written)"
  exit 1
fi

# A `{{skills_dir}}/unikit-…` path stays a path (nothing rewrites it): the doubled form must not appear.
QWEN_PATH_DAMAGE=$(grep -rE 'skills/skills unikit-' "$QWEN_DIR/.qwen/skills/" --include='*.md' 2>/dev/null \
  | wc -l | tr -d ' ' || true)
if [[ "$QWEN_PATH_DAMAGE" -ne 0 ]]; then
  echo "Assertion failed: qwen install: a skills path was damaged"
  echo "  Damaged paths (skills/skills unikit-): $QWEN_PATH_DAMAGE (expected 0)"
  grep -rE 'skills/skills unikit-' "$QWEN_DIR/.qwen/skills/" --include='*.md' | head -5
  exit 1
fi
assert_contains "$QWEN_DIR/.qwen/skills/unikit-execute/SKILL.md" \
  '\.qwen/skills/unikit-plan/references/TASK-FORMAT\.md' \
  "qwen install: the skills path in unikit-execute must reach the installed file intact"
echo "  ✓ qwen install: {{skills_dir}}/unikit-… paths intact"

# ─────────────────────────────────────────────────────
# Test 3c: Antigravity (skills-only — no subagents, local MCP config, postInstall rules)
# ─────────────────────────────────────────────────────
# Antigravity (IDE + CLI share one .agents/ workspace). Skills install as
# directories under .agents/skills/ (no workflows-split). supportsSubagents:false
# → no .agents/agents/ file. supportsMcp:true + settingsFile:'.agents/mcp_config.json',
# but configureMcp is only invoked from init.ts (not run_update here), so no MCP
# file is asserted in this block — the writer's output shape is covered by Test 12d.
# postInstall writes .agents/rules/unikit.md guardrails — it fires because ≥1 skill
# is (re)installed here (installSkills calls it after the skill loop). /unikit-* are
# NOT rewritten (skills triggered by description), so references stay verbatim.

ANTIGRAVITY_DIR="$TMPDIR/test-antigravity"
mkdir -p "$ANTIGRAVITY_DIR"

cat > "$ANTIGRAVITY_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "antigravity",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$ANTIGRAVITY_DIR"

seed_rule "$ANTIGRAVITY_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$ANTIGRAVITY_DIR"

# Skills install as .agents/skills/<name>/SKILL.md directories (skills-only)
assert_exists "$ANTIGRAVITY_DIR/.agents/skills/unikit/SKILL.md" \
  "antigravity: unikit skill installed as .agents/skills/<name>/SKILL.md"
# Reference-heavy skills keep their references/ (the reason we did NOT port the
# workflows-split — a flat branch would collapse same-named reference files).
assert_exists "$ANTIGRAVITY_DIR/.agents/skills/unikit/references/LANGUAGE_RULES_TEMPLATE.md" \
  "antigravity: unikit skill references/ delivered (non-flat, no workflows-split)"
# /unikit-* invocations are left verbatim (skills-only, no slash rewrite), same as
# DefaultTransformer — unikit-plan ships references/TASK-FORMAT.md with one.
assert_contains "$ANTIGRAVITY_DIR/.agents/skills/unikit-plan/references/TASK-FORMAT.md" '/unikit-implement' \
  "antigravity: references keep /unikit-* verbatim (skills-only, no invocation rewrite)"

# postInstall guardrails written (fires because ≥1 skill (re)installed)
assert_exists "$ANTIGRAVITY_DIR/.agents/rules/unikit.md" \
  "antigravity: postInstall wrote .agents/rules/unikit.md guardrails"
assert_contains "$ANTIGRAVITY_DIR/.agents/rules/unikit.md" '.agents/mcp_config.json' \
  "antigravity: rules file points at the local, automatically-configured .agents/mcp_config.json"
assert_contains "$ANTIGRAVITY_DIR/.agents/rules/unikit.md" '/unikit-plan' \
  "antigravity: rules file names the slash invocation of a skill (Antigravity 2.0 and CLI)"
assert_not_contains "$ANTIGRAVITY_DIR/.agents/rules/unikit.md" 'there is no .*slash command' \
  "antigravity: rules file no longer claims that Antigravity has no slash command"

# supportsSubagents:false → listed subagent must NOT materialize
assert_not_exists "$ANTIGRAVITY_DIR/.agents/agents/unikit-architecture-sidecar.md" \
  "antigravity: listed subagent NOT installed (supportsSubagents:false)"

# No {{...}} template tokens leak into skills or the rules file. {{settings_file}}
# now renders to the literal '.agents/mcp_config.json' (settingsFile is no longer
# null); {{skills_cli_agent_flag}} → "--agent antigravity". None stay raw.
ANTIGRAVITY_TOKEN_HITS=$(grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
  "$ANTIGRAVITY_DIR/.agents/skills/" "$ANTIGRAVITY_DIR/.agents/rules/" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)

if [[ "$ANTIGRAVITY_TOKEN_HITS" -eq 0 ]]; then
  echo "  ✓ antigravity: skills-only install (references kept), postInstall rules, no subagents, no {{...}} leak"
else
  echo "Assertion failed: antigravity install leaked $ANTIGRAVITY_TOKEN_HITS template placeholder(s)"
  grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
    "$ANTIGRAVITY_DIR/.agents/skills/" "$ANTIGRAVITY_DIR/.agents/rules/" --include='*.md' | head -5
  exit 1
fi

# ─────────────────────────────────────────────────────
# Test 3d: Kimi Code (own .kimi-code/ tree, adapted skill text, adapted subagent files, MCP)
# ─────────────────────────────────────────────────────
# Kimi Code gets its OWN tree (ADR-0001): skills in .kimi-code/skills, subagents in
# .kimi-code/agents, MCP in .kimi-code/mcp.json — nothing is written to the shared .agents/.
# Installed through `update`, which runs the same installSkills / installSubagents /
# reconcileMcpSettings the interactive `init` runs. Everything is asserted on the REAL
# skills/, subagents/ and mcp/universal/ catalog, never a synthetic copy. Each installed skill
# is the object of one claim: unikit (references, variable substitution), unikit-plan (a
# reference that names /unikit-implement), unikit-implement (general-purpose → coder,
# {{settings_file}}), unikit-fix, unikit-verify (the tree-hash command), unikit-gd-explore (a
# REFERENCE that spells the subagent type), unikit-gd-review (a !claude block), unikit-gd-brainstorm.
# The five subagents are the two coordinators (rewritten), the polisher and the worker (their
# `skills:` field becomes a read list) and a sidecar (untouched).

KIMI_DIR="$TMPDIR/test-kimi"
mkdir -p "$KIMI_DIR"

cat > "$KIMI_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7", "github": "github" } },
  "agents": [
    {
      "id": "kimi",
      "skillsDir": ".kimi-code/skills",
      "subagentsDir": ".kimi-code/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-fix", "unikit-verify", "unikit-gd-brainstorm", "unikit-gd-review", "unikit-gd-explore"],
      "installedSubagents": ["unikit-implement-coordinator", "unikit-plan-coordinator", "unikit-plan-polisher", "unikit-implement-worker", "unikit-review-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$KIMI_DIR"

seed_rule "$KIMI_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"

KIMI_TEST_HOME="$TMPDIR/test-kimi-home"
KIMI_TEST_USER_HOME="$TMPDIR/test-kimi-user-home"
KIMI_GLOBAL_CONFIG="$KIMI_TEST_HOME/config.toml"
mkdir -p "$KIMI_TEST_HOME" "$KIMI_TEST_USER_HOME"
cat > "$KIMI_GLOBAL_CONFIG" << 'EOF'
[providers.sentinel]
api_key = "FAKE_DO_NOT_CHANGE"

[models.existing]
provider = "sentinel"
model = "keep-existing-model"

[secondary_model]
default_model = "existing"
EOF
KIMI_GLOBAL_SHA=$(sha_of "$KIMI_GLOBAL_CONFIG")

# These are the exact welcome lines init prints through getAgentOnboarding.
KIMI_INIT_OUTPUT="$TMPDIR/kimi-init.out"
(cd "$ROOT_DIR" && KIMI_CODE_HOME="$KIMI_TEST_HOME" HOME="$KIMI_TEST_USER_HOME" USERPROFILE="$KIMI_TEST_USER_HOME" node --input-type=module -e "
  const { getAgentOnboarding } = await import('./dist/core/transformer.js');
  process.stdout.write(getAgentOnboarding('kimi').welcomeMessage.join('\n'));
") > "$KIMI_INIT_OUTPUT" 2>&1
assert_contains "$KIMI_INIT_OUTPUT" '\.kimi-code/kimi-subagent-models\.toml' \
  "Kimi init welcome prints the pool template path"
assert_contains "$KIMI_INIT_OUTPUT" 'does not write the Kimi global config' \
  "Kimi init welcome says global config is not written"

KIMI_UPDATE_OUTPUT="$TMPDIR/kimi-update.out"
(cd "$KIMI_DIR" && KIMI_CODE_HOME="$KIMI_TEST_HOME" HOME="$KIMI_TEST_USER_HOME" USERPROFILE="$KIMI_TEST_USER_HOME" node "$ROOT_DIR/dist/cli/index.js" update > "$KIMI_UPDATE_OUTPUT" 2>&1)
assert_contains "$KIMI_UPDATE_OUTPUT" '\.kimi-code/kimi-subagent-models\.toml' \
  "Kimi update prints the pool template path"
assert_contains "$KIMI_UPDATE_OUTPUT" '\$KIMI_CODE_HOME/config\.toml' \
  "Kimi update names the isolated global config location"
assert_same_sha "$KIMI_GLOBAL_CONFIG" "$KIMI_GLOBAL_SHA" \
  "Kimi init/update leaves global providers, auth and existing models byte-identical"

KIMI_SKILLS="$KIMI_DIR/.kimi-code/skills"
KIMI_AGENTS="$KIMI_DIR/.kimi-code/agents"
KIMI_MCP="$KIMI_DIR/.kimi-code/mcp.json"

# Kimi does not read the `skills:` field, so the adapter turns it into a read list of
# `.kimi-code/skills/<name>/SKILL.md` paths at the top of the installed file. The names come from
# the SOURCE agent file (no fixed count to go stale); every one must be listed, and nothing else.
assert_kimi_read_list() {
  local installed="$1" source_file="$2" label="$3" names name expected=0 listed
  names=$(awk '/^skills:/{f=1;next} f&&/^---$/{exit} f&&/^[[:space:]]+-[[:space:]]+/{sub(/^[[:space:]]+-[[:space:]]+/,""); print}' "$source_file")
  if [[ -z "$names" ]]; then
    echo "Assertion failed: $label: the source file lists no skills, so the read-list check would be vacuous ($source_file)"
    exit 1
  fi
  while IFS= read -r name; do
    assert_contains "$installed" '^- \.kimi-code/skills/'"${name}"'/SKILL\.md$' "$label: the read list names ${name}"
    expected=$((expected + 1))
  done <<< "$names"
  listed=$(grep -cE '^- \.kimi-code/skills/[^/]+/SKILL\.md$' "$installed" || true)
  if [[ "$listed" -ne "$expected" ]]; then
    echo "Assertion failed: $label: the read list holds $listed path(s), the source lists $expected skill(s)"
    grep -nE '^- \.kimi-code/skills/' "$installed" | head -10
    exit 1
  fi
  assert_not_contains "$installed" '^skills:' "$label: no skills: field left (Kimi ignores it)"
  assert_contains "$installed" '^Before you start, Read each file below and follow it as part of your instructions\.' \
    "$label: the read list opens with its intro line"
  assert_not_contains "$installed" '^- .*\{\{' "$label: no template placeholder in a read-list line"
}

# Own directory (ADR-0001, REQ-001)
assert_exists "$KIMI_SKILLS/unikit/SKILL.md" \
  "kimi: unikit skill installed as .kimi-code/skills/<name>/SKILL.md"
assert_exists "$KIMI_SKILLS/unikit/references/LANGUAGE_RULES_TEMPLATE.md" \
  "kimi: unikit skill references/ delivered"
assert_not_exists "$KIMI_DIR/.agents" \
  "kimi: the shared .agents/ directory is never created (ADR-0001)"

KIMI_SUBAGENT_MODELS_PATH="$KIMI_DIR/.kimi-code/kimi-subagent-models.toml"
KIMI_SUBAGENT_MODELS_LEGACY_PATH="$KIMI_DIR/.unikit/system/kimi-subagent-models.toml"
assert_exists "$KIMI_SUBAGENT_MODELS_PATH" "kimi: template installed in .kimi-code/"
assert_same_sha "$KIMI_SUBAGENT_MODELS_PATH" "$KIMI_SUBAGENT_MODELS_SOURCE_SHA" \
  "kimi: delivered template is byte-identical to data/"
assert_contains "$KIMI_SUBAGENT_MODELS_PATH" '^\[models\.unikit-reader\.overrides\]$' \
  "kimi: delivered template carries the reader effort override"
assert_not_exists "$KIMI_SUBAGENT_MODELS_LEGACY_PATH" "kimi: no legacy .unikit/system copy"
assert_not_contains "$KIMI_SUBAGENT_MODELS_PATH" '\{\{' \
  "kimi: delivered template has no unresolved vars"

# No invocation rewrite (REQ-002): /unikit-* is accepted as shorthand for /skill:unikit-*
assert_contains "$KIMI_SKILLS/unikit-plan/references/TASK-FORMAT.md" '/unikit-implement' \
  "kimi: references keep /unikit-* verbatim"
assert_not_contains "$KIMI_SKILLS/unikit-plan/references/TASK-FORMAT.md" '\$unikit-implement|/skills unikit-implement' \
  "kimi: no Codex/Qwen-style invocation rewrite"

# Variable substitution (REQ-001): {{settings_file}} → .kimi-code/mcp.json, nothing raw left
# (the substitution of {{settings_file}} is asserted by BR-13 in test-bridges.mjs: no base skill writes the variable any more)
assert_not_contains "$KIMI_SKILLS/unikit-implement/SKILL.md" '\.agents/mcp_config\.json' \
  "kimi: no Antigravity settings path in a Kimi skill"
KIMI_TOKEN_RE="\{\{($TEMPLATE_NAMES_ERE)\}\}|\{\{agent_skill_call:"
KIMI_TOKEN_HITS=$(grep -rE "$KIMI_TOKEN_RE" "$KIMI_DIR/.kimi-code" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$KIMI_TOKEN_HITS" -ne 0 ]]; then
  echo "Assertion failed: kimi install leaked $KIMI_TOKEN_HITS template placeholder(s)"
  grep -rE "$KIMI_TOKEN_RE" "$KIMI_DIR/.kimi-code" --include='*.md' | head -5
  exit 1
fi

# The worker type is `coder` through the agent profile, in SKILL.md AND in references (REQ-007, ASP-REQ-006)
KIMI_GP_HITS=$(grep -rEn 'subagent_type:[[:space:]]*"?general-purpose|`general-purpose`' "$KIMI_SKILLS" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$KIMI_GP_HITS" -ne 0 ]]; then
  echo "Assertion failed: kimi skills still name the general-purpose subagent type in $KIMI_GP_HITS place(s)"
  grep -rEn 'subagent_type:[[:space:]]*"?general-purpose|`general-purpose`' "$KIMI_SKILLS" --include='*.md' | head -5
  exit 1
fi
assert_contains "$KIMI_SKILLS/unikit-implement/SKILL.md" 'subagent_type: "coder"' \
  "kimi: unikit-implement spawns the coder type"
# The delegation names the skill FILE by its installed path: the `skills:` key of an Agent call
# delivers nothing on Kimi (live check 2026-10-06), so the subagent reads the file itself.
assert_contains "$KIMI_SKILLS/unikit-implement/SKILL.md" \
  'Read \.kimi-code/skills/unikit-execute/SKILL\.md in full before you do anything else' \
  "kimi: develop-agent reads the execute skill file from .kimi-code/skills"
assert_not_contains "$KIMI_SKILLS/unikit-implement/SKILL.md" 'follow it as your instructions throughout this task' \
  "kimi: the retired delegation phrase is gone"
assert_not_contains "$KIMI_SKILLS/unikit-implement/SKILL.md" '^[[:space:]]*skills:[[:space:]]*\[' \
  "kimi: no skills: [...] key left in a delegation call"
assert_contains "$KIMI_SKILLS/unikit-gd-explore/references/delegation-contract.md" 'subagent_type: "coder"' \
  "kimi: a REFERENCE file carries the profile variable too (profile variable in a reference)"
assert_contains "$KIMI_SKILLS/unikit-gd-review/SKILL.md" 'subagent_type: coder' \
  "kimi: lens-agent names the worker type"
assert_not_contains "$KIMI_SKILLS/unikit-gd-review/SKILL.md" 'model: sonnet' \
  "kimi: Kimi has no model default"
# The reader type is `explore` in lower case (the profile), never the capitalised Claude spelling (ASP-DEC-003)
KIMI_EXPLORE_FILES=$(grep -rEl 'subagent_type:[[:space:]]*"?Explore' "$KIMI_SKILLS" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$KIMI_EXPLORE_FILES" -ne 0 ]]; then
  echo "Assertion failed: kimi skills name the capitalised Explore type in $KIMI_EXPLORE_FILES file(s) — the profile reader type is explore"
  grep -rEn 'subagent_type:[[:space:]]*"?Explore' "$KIMI_SKILLS" --include='*.md' | cut -c1-160 | head -5
  exit 1
fi
assert_contains "$KIMI_SKILLS/unikit-fix/SKILL.md" 'subagent_type: explore, model: <model>, prompt:' \
  "kimi: recon-agent launches the profile's reader type with the model slot"
assert_not_contains "$KIMI_SKILLS/unikit-fix/SKILL.md" 'effort: <effort>' \
  "kimi: recon-agent has no effort slot"

# No positional-argument token in a SKILL.md body (REQ-004, DEC-012)
KIMI_DOLLAR_HITS=$(grep -rEn '\$[0-9]' "$KIMI_SKILLS" --include='SKILL.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$KIMI_DOLLAR_HITS" -ne 0 ]]; then
  echo "Assertion failed: kimi SKILL.md bodies carry $KIMI_DOLLAR_HITS positional token(s) (\$0, \$1, …)"
  grep -rEn '\$[0-9]' "$KIMI_SKILLS" --include='SKILL.md' | cut -c1-160 | head -5
  exit 1
fi
assert_contains "$KIMI_SKILLS/unikit-verify/SKILL.md" 'node \.unikit/system/tree-hash\.mjs' \
  "kimi: verify runs the tree-hash script"

# Coordinators (REQ-008, DEC-015, DEC-016): Agent(...) → Agent + subagents:, ${base_prompt}, kimi --agent
KIMI_COORD="$KIMI_AGENTS/unikit-implement-coordinator.md"
assert_exists "$KIMI_COORD" "kimi: unikit-implement-coordinator installed into .kimi-code/agents"
frontmatter_of "$KIMI_COORD" > "$TMPDIR/kimi-coord.fm"
assert_contains "$TMPDIR/kimi-coord.fm" '^  - Agent$' "kimi: coordinator tools: carries the plain Agent tool"
assert_not_contains "$TMPDIR/kimi-coord.fm" 'Agent\(' "kimi: no Agent(...) entry left in the coordinator tools:"
assert_contains "$TMPDIR/kimi-coord.fm" '^subagents:$' "kimi: coordinator has a subagents: list"
for KIMI_SUB in unikit-implement-worker unikit-review-sidecar unikit-architecture-sidecar unikit-commit-sidecar unikit-docs-sidecar; do
  assert_contains "$TMPDIR/kimi-coord.fm" "^  - ${KIMI_SUB}\$" "kimi: coordinator subagents: lists ${KIMI_SUB}"
done
if [[ "$(body_first_line_of "$KIMI_COORD")" != '${base_prompt}' ]]; then
  echo "Assertion failed: kimi: the first body line of the coordinator must be \${base_prompt}"
  exit 1
fi
assert_contains "$KIMI_COORD" 'kimi --agent unikit-implement-coordinator' "kimi: launch command rewritten"
assert_not_contains "$KIMI_COORD" 'claude --agent' "kimi: no claude launch command left in the coordinator"
assert_contains "$KIMI_COORD" '^Agent\(unikit-implement-worker\):' \
  "kimi: illustrative Agent(...) lines in the body are untouched"
assert_kimi_read_list "$KIMI_COORD" "$ROOT_DIR/subagents/unikit-implement-coordinator.md" "kimi: coordinator"

KIMI_PLAN_COORD="$KIMI_AGENTS/unikit-plan-coordinator.md"
assert_exists "$KIMI_PLAN_COORD" "kimi: unikit-plan-coordinator installed into .kimi-code/agents"
frontmatter_of "$KIMI_PLAN_COORD" > "$TMPDIR/kimi-plan-coord.fm"
assert_contains "$TMPDIR/kimi-plan-coord.fm" '^  - Agent$' "kimi: plan coordinator carries the plain Agent tool"
assert_not_contains "$TMPDIR/kimi-plan-coord.fm" 'Agent\(' "kimi: no Agent(...) entry left in the plan coordinator"
assert_contains "$TMPDIR/kimi-plan-coord.fm" '^subagents:$' "kimi: plan coordinator has a subagents: list"
assert_contains "$TMPDIR/kimi-plan-coord.fm" '^  - unikit-plan-polisher$' "kimi: plan coordinator lists the polisher"
if [[ "$(body_first_line_of "$KIMI_PLAN_COORD")" != '${base_prompt}' ]]; then
  echo "Assertion failed: kimi: the first body line of the plan coordinator must be \${base_prompt}"
  exit 1
fi
assert_contains "$KIMI_PLAN_COORD" 'kimi --agent unikit-plan-coordinator' "kimi: plan coordinator launch command rewritten"

# A worker, a polisher and a sidecar are not top-level agents: no ${base_prompt}, no subagents: list
for KIMI_PLAIN in unikit-implement-worker unikit-plan-polisher unikit-review-sidecar; do
  assert_exists "$KIMI_AGENTS/$KIMI_PLAIN.md" "kimi: $KIMI_PLAIN installed"
  assert_not_contains "$KIMI_AGENTS/$KIMI_PLAIN.md" 'base_prompt' "kimi: $KIMI_PLAIN gets no \${base_prompt}"
  frontmatter_of "$KIMI_AGENTS/$KIMI_PLAIN.md" > "$TMPDIR/kimi-$KIMI_PLAIN.fm"
  assert_not_contains "$TMPDIR/kimi-$KIMI_PLAIN.fm" '^subagents:$' "kimi: $KIMI_PLAIN gets no subagents: list"
done
frontmatter_of "$KIMI_AGENTS/unikit-implement-worker.md" > "$TMPDIR/kimi-worker.fm"
assert_contains "$TMPDIR/kimi-worker.fm" '^  - Skill$' "kimi: worker keeps its Skill tool"
# `skills:` is gone from the frontmatter and its names are a read list at the top of the body
# (Kimi does not read the field: live check 2026-10-06, Kimi 2.1.1). The worker names execute and verify.
assert_kimi_read_list "$KIMI_AGENTS/unikit-implement-worker.md" "$ROOT_DIR/subagents/unikit-implement-worker.md" "kimi: worker"
assert_contains "$KIMI_AGENTS/unikit-implement-worker.md" '^- \.kimi-code/skills/unikit-execute/SKILL\.md$' \
  "kimi: worker reads the execute rules named in its source"
assert_contains "$KIMI_AGENTS/unikit-implement-worker.md" '^- \.kimi-code/skills/unikit-verify/SKILL\.md$' \
  "kimi: worker reads the verify rules named in its source"
assert_kimi_read_list "$KIMI_AGENTS/unikit-plan-polisher.md" "$ROOT_DIR/subagents/unikit-plan-polisher.md" "kimi: plan polisher"
# A sidecar lists no skills: its file is not touched by the read-list step
assert_not_contains "$KIMI_AGENTS/unikit-review-sidecar.md" 'Before you start, Read each file below' \
  "kimi: a sidecar without skills: gets no read list"

# MCP (REQ-003): bearerTokenEnvVar, no type, no raw reference, no Antigravity placeholder
assert_exists "$KIMI_MCP" "kimi: update wrote .kimi-code/mcp.json"
assert_contains "$KIMI_MCP" '"bearerTokenEnvVar": "GITHUB_PAT"' "kimi: the variable NAME goes into bearerTokenEnvVar"
assert_contains "$KIMI_MCP" '"url": "https://mcp.context7.com/mcp"' "kimi: the Context7 URL is written"
assert_not_contains "$KIMI_MCP" '"type"' "kimi: no type field (the transport is read off command/url)"
assert_not_contains "$KIMI_MCP" '\{\{env:' "kimi: no raw {{env:...}} reference"
assert_not_contains "$KIMI_MCP" 'YOUR_GITHUB_PAT' "kimi: no Antigravity-style placeholder"
# The word `Authorization` is legitimately present (Context7's _comment names it), so the
# absence of the header is asserted on the STRUCTURE of the github entry, not by text search.
KIMI_GH_SHAPE=$(node -e "const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); const e = j.mcpServers.github; process.stdout.write(e && e.headers === undefined && e.type === undefined && e.bearerTokenEnvVar === 'GITHUB_PAT' ? 'ok' : 'bad');" "$KIMI_MCP")
[[ "$KIMI_GH_SHAPE" == "ok" ]] || { echo "Assertion failed: kimi github entry must carry bearerTokenEnvVar and neither headers nor type"; exit 1; }

# Deselecting Kimi removes both its agent-scoped template and a legacy system-asset copy.
mkdir -p "$KIMI_DIR/.unikit/system"
printf 'legacy template\n' > "$KIMI_SUBAGENT_MODELS_LEGACY_PATH"
node -e "const fs = require('fs'); const f = process.argv[1]; const c = JSON.parse(fs.readFileSync(f, 'utf8')); c.agents = [{ id: 'claude', skillsDir: '.claude/skills', subagentsDir: '.claude/agents', installedSkills: [], installedSubagents: [] }]; fs.writeFileSync(f, JSON.stringify(c, null, 2));" "$KIMI_DIR/.unikit.json"
run_update "$KIMI_DIR"
assert_not_exists "$KIMI_SUBAGENT_MODELS_PATH" "kimi: deselection removes the .kimi-code template"
assert_not_exists "$KIMI_SUBAGENT_MODELS_LEGACY_PATH" "kimi: deselection also removes the legacy system-asset copy"

echo "  ✓ kimi: own .kimi-code/ tree, worker type coder from the profile (skills + references), no \$N token, adapted coordinators, bearerTokenEnvVar MCP"

# ─────────────────────────────────────────────────────
# Test 3e: Universal / Other (shared .agents/skills, Claude-vocabulary text, MCP in .mcp.json)
# ─────────────────────────────────────────────────────
# The universal agent is for runtimes UniKit does not name: skills in the shared .agents/skills,
# the subagent types are the Claude literals (as AI Factory writes them), the model default is
# empty, MCP goes into .mcp.json through Claude's writer. It writes nothing else: no subagent
# files, no rules file (that is Antigravity's postInstall) and no .agents/mcp_config.json.
# Installed through `update`, on the REAL skills/ and the real mcp/universal/ catalog.

UNIVERSAL_DIR="$TMPDIR/test-universal"
mkdir -p "$UNIVERSAL_DIR"

cat > "$UNIVERSAL_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7", "github": "github" } },
  "agents": [
    {
      "id": "universal",
      "skillsDir": ".agents/skills",
      "subagentsDir": ".agents/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-implement", "unikit-fix", "unikit-explore", "unikit-gd-explore"],
      "installedSubagents": ["unikit-architecture-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$UNIVERSAL_DIR"

seed_rule "$UNIVERSAL_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$UNIVERSAL_DIR"

UNIVERSAL_SKILLS="$UNIVERSAL_DIR/.agents/skills"
UNIVERSAL_MCP="$UNIVERSAL_DIR/.mcp.json"

# Skills in the shared directory, text untouched by any rewrite
assert_exists "$UNIVERSAL_SKILLS/unikit/SKILL.md" \
  "universal: unikit skill installed as .agents/skills/<name>/SKILL.md"
assert_exists "$UNIVERSAL_SKILLS/unikit/references/LANGUAGE_RULES_TEMPLATE.md" \
  "universal: unikit skill references/ delivered"
assert_contains "$UNIVERSAL_SKILLS/unikit-plan/references/TASK-FORMAT.md" '/unikit-implement' \
  "universal: references keep /unikit-* verbatim (no invocation rewrite)"

# Nothing but skills and .mcp.json: no subagents (even a listed one), no rules file, no Antigravity MCP file
assert_not_exists "$UNIVERSAL_DIR/.agents/agents" \
  "universal: no subagent directory (supportsSubagents:false), a listed subagent is not installed"
assert_not_exists "$UNIVERSAL_DIR/.agents/rules" \
  "universal: no guardrails file (that is Antigravity's postInstall)"
assert_not_exists "$UNIVERSAL_DIR/.agents/mcp_config.json" \
  "universal: no Antigravity MCP file"

# Variable substitution and the profile: settings file, Claude's types, no model, no Codex block
# (the substitution of {{settings_file}} is asserted by BR-13 in test-bridges.mjs: no base skill writes the variable any more)
assert_not_contains "$UNIVERSAL_SKILLS/unikit-implement/SKILL.md" '\.agents/mcp_config\.json' \
  "universal: no Antigravity settings path in a universal skill"
assert_contains "$UNIVERSAL_SKILLS/unikit-implement/SKILL.md" 'subagent_type: "general-purpose"' \
  "universal: the worker type is the Claude literal"
assert_contains "$UNIVERSAL_SKILLS/unikit-implement/SKILL.md" \
  'Read \.agents/skills/unikit-execute/SKILL\.md in full before you do anything else' \
  "universal: develop-agent reads the execute skill file from the shared .agents/skills"
assert_not_contains "$UNIVERSAL_SKILLS/unikit-implement/SKILL.md" 'subagent_type: "(self|coder|worker|generalPurpose|general)"' \
  "universal: no other agent's worker type"
assert_contains "$UNIVERSAL_SKILLS/unikit-fix/SKILL.md" 'subagent_type: Explore, prompt:' \
  "universal: recon-agent launches the reader type Explore"
assert_contains "$UNIVERSAL_SKILLS/unikit-explore/SKILL.md" 'subagents\.model\.universal' \
  "universal: the model rule names its own config key"
assert_contains "$UNIVERSAL_SKILLS/unikit-explore/SKILL.md" 'built-in model of a reader and a validator: `"inherit"`' \
  "universal: the built-in model default is inherit (no model argument)"
assert_not_contains "$UNIVERSAL_SKILLS/unikit-explore/SKILL.md" 'Subagent Delegation.*BLOCKING PRE-REQUISITE' \
  "universal: no Codex ask-the-user block (DEC-008)"
UNIVERSAL_TOKEN_RE="\{\{($TEMPLATE_NAMES_ERE)\}\}|\{\{agent_skill_call:"
UNIVERSAL_TOKEN_HITS=$(grep -rE "$UNIVERSAL_TOKEN_RE" "$UNIVERSAL_DIR/.agents" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)
if [[ "$UNIVERSAL_TOKEN_HITS" -ne 0 ]]; then
  echo "Assertion failed: universal install leaked $UNIVERSAL_TOKEN_HITS template placeholder(s)"
  grep -rE "$UNIVERSAL_TOKEN_RE" "$UNIVERSAL_DIR/.agents" --include='*.md' | head -5
  exit 1
fi

# MCP in Claude Code's file and spelling (DEC-007)
assert_exists "$UNIVERSAL_MCP" "universal: update wrote .mcp.json"
assert_contains "$UNIVERSAL_MCP" '"context7"' "universal: the Context7 server is written"
assert_contains "$UNIVERSAL_MCP" 'Bearer \$\{GITHUB_PAT\}' "universal: the GitHub token is a \${GITHUB_PAT} reference, Claude Code's syntax"
assert_not_contains "$UNIVERSAL_MCP" 'bearerTokenEnvVar|serverUrl|YOUR_GITHUB_PAT' "universal: no other client's MCP spelling"

echo "  ✓ universal: skills in the shared .agents/skills (Claude vocabulary, no model, no Codex block), MCP in .mcp.json, nothing else written"

# ─────────────────────────────────────────────────────
# Test 4: RULES_INDEX.md end-to-end smoke after `unikit-ai update`
# ─────────────────────────────────────────────────────
# Update should drive syncRulesState which regenerates the index. The
# detailed index format assertions (section headers, lowercase-hyphen
# guard, Required By/Load When columns, whitelist bootstrap, aggregated
# install report) now live in scripts/test-rules-install.sh and
# scripts/test-rules-sync.sh — this block only keeps the end-to-end
# smoke that catches "update flow forgot to call sync".

RULES_INDEX="$CLAUDE_DIR/.unikit/memory/code/RULES_INDEX.md"
assert_exists "$RULES_INDEX" "RULES_INDEX.md should exist after update"
assert_contains "$RULES_INDEX" "## Core" "RULES_INDEX should have Core section"
assert_contains "$RULES_INDEX" "code-style" "RULES_INDEX should contain seeded core rule"
# The rule-topics reading protocol lives in the template's Step 1 and reaches the project
# only through this regeneration — the one end-to-end proof that the canon is delivered.
assert_contains "$RULES_INDEX" "Project rule topics" "RULES_INDEX should carry the project rule-topics protocol (Step 1 canon)"
assert_contains "$RULES_INDEX" "Project architecture topics" "RULES_INDEX should carry the project architecture-topics protocol (Step 1 canon)"

# ─────────────────────────────────────────────────────
# Test 5: (removed)
# Legacy settings preservation test was removed during the config.yaml
# port. The old settings artifact and its language field are no longer
# produced or read by the TS pipeline — language config now lives in
# .unikit/config.yaml, bootstrapped by the /unikit skill at first run.
# ─────────────────────────────────────────────────────

# ─────────────────────────────────────────────────────
# Test 6: Local rule preservation (replaces the declined test)
# ─────────────────────────────────────────────────────
# The `declined` field was removed with the registry refactor. Local
# modifications are now protected by the syncRulesState local-modification
# guard (installed_hash check in Phase 2). Without --force, a rule tagged
# `source: local` is never overwritten by the registry, even if an entry of
# the same id exists in the remote catalog.

LOCAL_DIR="$TMPDIR/test-local-pres"
mkdir -p "$LOCAL_DIR/.unikit/memory/code/stack"

CUSTOM_CONTENT="# My custom rngneeds rules
This file was manually edited by the user."
echo "$CUSTOM_CONTENT" > "$LOCAL_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_RNGNEEDS}.md"

cat > "$LOCAL_DIR/.unikit.json" << 'EOF'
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
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$LOCAL_DIR"

seed_rule "$LOCAL_DIR" unity stack "$STACK_RULE_UNITY_UNITASK"
run_update "$LOCAL_DIR"

# Custom rngneeds.md content must survive the update (syncRulesState Phase 1
# tags it as `source: local`; Phase 2 skips it because origin != registry).
assert_exists "$LOCAL_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_RNGNEEDS}.md" "local rule file should not be deleted"
assert_file_content "$LOCAL_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_RNGNEEDS}.md" "$CUSTOM_CONTENT" \
  "local rule should preserve user content, not be overwritten by registry"
assert_exists "$LOCAL_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_UNITASK}.md" "seeded rule should be present"

# Config should no longer carry the legacy `declined` field after save.
DECLINED_FIELD=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(c.rules.declined === undefined ? 'absent' : 'present');
" "$LOCAL_DIR/.unikit.json")
if [[ "$DECLINED_FIELD" == "absent" ]]; then
  echo "  ✓ local rules: user content preserved; config has no legacy declined field"
else
  echo "Assertion failed: config still carries a 'declined' field after update"
  exit 1
fi

# ─────────────────────────────────────────────────────
# Test 7: ENGINE_RULES.md installation for Unity
# ─────────────────────────────────────────────────────

# The claude dir was already updated with engine: "unity"
# Check that ENGINE_RULES.md was installed for unikit skill
assert_exists "$CLAUDE_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" \
  "ENGINE_RULES.md should be installed for unikit (unity)"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-verify/references/ENGINE_RULES.md" \
  "ENGINE_RULES.md should be installed for unikit-verify (unity)"
assert_contains "$CLAUDE_DIR/.claude/skills/unikit-verify/references/ENGINE_RULES.md" \
  "Engine Rules: Unity" "unikit-verify ENGINE_RULES.md should have Unity header"

# unikit-plan gained a planning vocabulary in phase 2. Part 4 of test-skills.sh asserts the
# template exists in the SOURCE tree; this asserts it actually reaches the project. The
# Test 7 fixture has unikit-plan in installedSkills (see the config at the top of this file).
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "ENGINE_RULES.md should be installed for unikit-plan (unity)"
assert_contains "$CLAUDE_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "Engine Rules: Unity" "unikit-plan ENGINE_RULES.md should have Unity header"

echo "  ✓ ENGINE_RULES.md: installed for unity engine (unikit + unikit-verify + unikit-plan)"

# unikit-memory ships a scripts/ subdir (the single self-contained material-prep.py) — the
# first skill to do so. The non-flat transformer copies the whole skill dir, but nothing
# else asserts the scripts/ subdir actually lands in an installed project; guard the
# delivery here (PLAN.md T10 load-bearing (b), install half).
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-memory/scripts/material-prep.py" \
  "material-prep.py should be delivered into the installed unikit-memory skill (scripts/ subdir)"
echo "  ✓ unikit-memory: scripts/material-prep.py delivered on install"
# unikit-rules ships the second scripts/ subdir: rules-layout.mjs, which optimise runs.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-rules/scripts/rules-layout.mjs" \
  "rules-layout.mjs should be delivered into the installed unikit-rules skill (scripts/ subdir)"
echo "  ✓ unikit-rules: scripts/rules-layout.mjs delivered on install"

# unikit-plan ships the third scripts/ subdir: plan-bundle.mjs, which checks and moves an
# ultra bundle at the end of a disk-first planning.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-plan/scripts/plan-bundle.mjs" \
  "plan-bundle.mjs should be delivered into the installed unikit-plan skill (scripts/ subdir)"
echo "  ✓ unikit-plan: scripts/plan-bundle.mjs delivered on install"

# unikit-pr ships two references: the PR text rules (read every run) and the safe-merge
# steps (read only at the merge level). run_update has no --install-new, so the skill is in
# this fixture's installedSkills — without it nothing below would be delivered at all.
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-pr/SKILL.md" \
  "unikit-pr should be installed"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-pr/references/pr-text.md" \
  "unikit-pr/references/pr-text.md should be delivered"
assert_exists "$CLAUDE_DIR/.claude/skills/unikit-pr/references/safe-merge.md" \
  "unikit-pr/references/safe-merge.md should be delivered"
echo "  ✓ unikit-pr: SKILL.md and both references delivered on install"

# ─────────────────────────────────────────────────────
# Test 8: ENGINE_RULES.md installation for Godot
# ─────────────────────────────────────────────────────

GODOT_DIR="$TMPDIR/test-godot"
mkdir -p "$GODOT_DIR"

cat > "$GODOT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "godot",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-architecture", "unikit-plan"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$GODOT_DIR"

seed_rule "$GODOT_DIR" godot core "$CORE_RULE_GODOT_CODE_STYLE"
run_update "$GODOT_DIR"

assert_exists "$GODOT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" \
  "ENGINE_RULES.md should be installed for unikit (godot)"
assert_exists "$GODOT_DIR/.claude/skills/unikit-architecture/references/ENGINE_RULES.md" \
  "ENGINE_RULES.md should be installed for unikit-architecture (godot)"
# unikit-architecture ships a scripts/ subdir (architecture-layout.mjs, which optimise runs) and two
# mode references; the engine file lands next to them and replaces none of them.
assert_exists "$GODOT_DIR/.claude/skills/unikit-architecture/scripts/architecture-layout.mjs" \
  "architecture-layout.mjs should be delivered into the installed unikit-architecture skill (scripts/ subdir)"
assert_exists "$GODOT_DIR/.claude/skills/unikit-architecture/references/mode-update.md" \
  "mode-update.md should be delivered next to ENGINE_RULES.md in unikit-architecture"
assert_exists "$GODOT_DIR/.claude/skills/unikit-architecture/references/mode-optimise.md" \
  "mode-optimise.md should be delivered next to ENGINE_RULES.md in unikit-architecture"
echo "  ✓ unikit-architecture: architecture-layout.mjs and both mode references delivered next to ENGINE_RULES.md"

# Verify Godot rules are from the Godot template, not Unity
assert_contains "$GODOT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" \
  "Engine Rules: Godot" "Godot ENGINE_RULES.md should have Godot header"

# The planning vocabulary ships for godot too. It is an engine file of the skill
# (skills/unikit-plan/engines/godot/references/ENGINE_RULES.md), laid over references/ by the skill
# install itself — so it arrives with an INSTALLED unikit-plan only, which is why the fixture lists
# it (the retired template step wrote it into the folder of a skill that was not installed).
# This assertion is what notices if the godot engine file of unikit-plan is removed, or if the
# overlay stops laying it over references/.
assert_exists "$GODOT_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "unikit-plan ENGINE_RULES.md should be installed for godot"
assert_contains "$GODOT_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "Engine Rules: Godot" "unikit-plan ENGINE_RULES.md should carry the Godot planning header"

echo "  ✓ ENGINE_RULES.md: installed for godot engine (unikit, unikit-architecture, unikit-plan)"

# ─────────────────────────────────────────────────────
# Test 8b: engine-template delivery on godot-net and unreal-engine-5
# ─────────────────────────────────────────────────────
# The two engines the old template step had no coverage for at all — and godot-net is the
# ONE engine whose engine files diverge per skill: godot-net inherits unikit-docs engine
# files from godot (ENGINE_REGISTRY parent), while plan has its own godot-net file. A mix-up
# there hands the user another engine's file and nothing else in the suite would notice.
#
# Asserted by EXACT HEADERS, one per file, because the headers are set per skill and there
# is no shared template: only the header distinguishes "godot-net got its own vocabulary"
# from "godot-net got godot's".
#
# seed_rule is deliberately NOT called: neither engine exists in the minimal-valid fixture.
# That is fine and measured — `update` exits 0, prints "Rules up to date", and still
# installs every listed skill with its engine files. It matters because run_update swallows
# output and `set -euo pipefail` would take the whole script down on a non-zero code.
# Engine files arrive with an INSTALLED skill only, so each fixture lists the skills it asserts.
#
# assert_contains is grep -qE, so the patterns are ERE: the dot in ".NET" is escaped.

GODOT_NET_DIR="$TMPDIR/test-godot-net"
mkdir -p "$GODOT_NET_DIR"
cat > "$GODOT_NET_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "godot-net",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-verify", "unikit-docs"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$GODOT_NET_DIR"
run_update "$GODOT_NET_DIR"

assert_contains "$GODOT_NET_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "Engine Rules: Godot 4 \.NET" "godot-net unikit-plan must get GODOT_NET_RULES.md"
assert_contains "$GODOT_NET_DIR/.claude/skills/unikit-verify/references/ENGINE_RULES.md" \
  "Engine Rules: Godot 4 \.NET" "godot-net unikit-verify must get GODOT_NET_RULES.md"
# The divergence itself: docs has no .NET variant, so godot-net falls back to the shared one.
assert_contains "$GODOT_NET_DIR/.claude/skills/unikit-docs/references/ENGINE_RULES.md" \
  "Godot 4 Documentation Rules" "godot-net unikit-docs must get the shared GODOT_RULES.md"

UE5_DIR="$TMPDIR/test-unreal"
mkdir -p "$UE5_DIR"
cat > "$UE5_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unreal-engine-5",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit", "unikit-plan", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$UE5_DIR"
run_update "$UE5_DIR"

assert_contains "$UE5_DIR/.claude/skills/unikit-plan/references/ENGINE_RULES.md" \
  "Engine Rules: Unreal Engine 5" "unreal-engine-5 unikit-plan must get UNREAL_ENGINE_5_RULES.md"
assert_contains "$UE5_DIR/.claude/skills/unikit-verify/references/ENGINE_RULES.md" \
  "Engine Rules: Unreal Engine 5" "unreal-engine-5 unikit-verify must get UNREAL_ENGINE_5_RULES.md"

echo "  ✓ engine templates: godot-net (plan/verify .NET, docs shared) and unreal-engine-5 delivered"

# ─────────────────────────────────────────────────────
# Test 9: Engine-specific rules paths
# ─────────────────────────────────────────────────────

# Godot core rules should be installed from memory/godot/core/
assert_exists "$GODOT_DIR/.unikit/memory/code/core/${CORE_RULE_GODOT_CODE_STYLE}.md" "godot core rule should be installed"

echo "  ✓ engine-specific rules: godot core rules installed"

# ─────────────────────────────────────────────────────
# Test 10: MCP configuration writes correct server configs
# ─────────────────────────────────────────────────────

MCP_DIR="$TMPDIR/test-mcp"
mkdir -p "$MCP_DIR/.claude"

cat > "$MCP_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": { "context7": "context7" } },
  "engineBridges": { "selected": { "unity-mcp": "EngineMCP" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": ["unikit-architecture-sidecar",
                              "unikit-implement-coordinator", "unikit-plan-coordinator",
                              "unikit-implement-worker", "unikit-plan-polisher",
                              "unikit-commit-sidecar",
                              "unikit-docs-sidecar", "unikit-review-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$MCP_DIR"

seed_rule "$MCP_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$MCP_DIR"

# Note: MCP config is written during init, not update. Just verify skills installed.
assert_exists "$MCP_DIR/.claude/skills/unikit/SKILL.md" "claude skill should be installed"

# No agent carries the retired 'Subagent Delegation' block; the generic no-leak sweep for markers
# runs at the end of this script.
assert_not_contains "$MCP_DIR/.claude/skills/unikit/SKILL.md" \
  "Subagent Delegation" "claude install: no 'Subagent Delegation' block"

# Subagent files should be installed for claude (supportsSubagents: true)
assert_exists "$MCP_DIR/.claude/agents/unikit-architecture-sidecar.md" "subagent files must be installed for claude"
assert_exists "$MCP_DIR/.claude/agents/unikit-implement-coordinator.md" "unikit-implement-coordinator subagent must be installed for claude"
assert_exists "$MCP_DIR/.claude/agents/unikit-plan-coordinator.md" "unikit-plan-coordinator subagent must be installed for claude"

# managedSubagents hash tracking should be persisted after update
node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const m = c.agents[0].managedSubagents || {};
  if (!m['unikit-architecture-sidecar']) { process.exit(1); }
  if (!m['unikit-architecture-sidecar'].sourceHash || !m['unikit-architecture-sidecar'].installedHash) { process.exit(1); }
" "$MCP_DIR/.unikit.json"

echo "  ✓ MCP config: claude agent setup works with the key→code servers map"
echo "  ✓ managedSubagents: hash tracking persisted for claude subagents"

# Check no template placeholders remain in installed subagents
SUBAGENT_TEMPLATE_HITS=$(grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
  "$MCP_DIR/.claude/agents/" --include='*.md' 2>/dev/null | wc -l | tr -d ' ' || true)

if [[ "$SUBAGENT_TEMPLATE_HITS" -eq 0 ]]; then
  echo "  ✓ template substitution: no {{...}} placeholders in installed subagents"
else
  echo "Assertion failed: found $SUBAGENT_TEMPLATE_HITS unresolved template placeholders in subagents"
  grep -rE "\{\{($TEMPLATE_NAMES_ERE)\}\}" \
    "$MCP_DIR/.claude/agents/" --include='*.md' | head -5
  exit 1
fi

# ─────────────────────────────────────────────────────
# Test 11: Backward compat - no engine field defaults to unity
# ─────────────────────────────────────────────────────

COMPAT_DIR="$TMPDIR/test-compat"
mkdir -p "$COMPAT_DIR"

# Config WITHOUT engine field (old format)
cat > "$COMPAT_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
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
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF

seed_rule "$COMPAT_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
seed_rule "$COMPAT_DIR" unity stack "$STACK_RULE_UNITY_UNITASK"
run_update "$COMPAT_DIR"

# Seeded rules must survive the update (sync registers them as local).
assert_exists "$COMPAT_DIR/.unikit/memory/code/core/${CORE_RULE_UNITY_CODE_STYLE}.md" "backward compat: core rule present after sync"
assert_exists "$COMPAT_DIR/.unikit/memory/code/stack/${STACK_RULE_UNITY_UNITASK}.md" "backward compat: stack rule present after sync"

# Engine templates should be installed (defaults to unity)
assert_exists "$COMPAT_DIR/.claude/skills/unikit/references/ENGINE_RULES.md" \
  "backward compat: ENGINE_RULES.md installed with default unity"

# Config should now have engine field after update
SAVED_ENGINE=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(c.engine || 'missing');
" "$COMPAT_DIR/.unikit.json")

if [[ "$SAVED_ENGINE" == "unity" ]]; then
  echo "  ✓ backward compat: no engine field -> unity (rules, templates, config all correct)"
else
  echo "Assertion failed: backward compat engine should be 'unity', got '$SAVED_ENGINE'"
  exit 1
fi

# The following rules-specific tests were removed during the dedicated
# test-rules coverage refactor. Their assertions moved into:
#   - test-rules-install.sh  — stack rule references / aspid-mvvm install
#   - test-rules-sync.sh      — empty-project sync, stale RULES_INDEX removal
#   - test-rules-status.sh    — null rulesRegistry → official URL resolution
#   - test-rules-registry.sh  — registry --json null resolution, text mode
# Run those files directly (or via `npm test`) to cover the rules surface.

# ─────────────────────────────────────────────────────
# Test 12: Codex MCP config via direct call (stdio + HTTP)
# ─────────────────────────────────────────────────────
# Drives configureMcp('codex') directly because the init wizard is
# interactive (no non-TTY driver). Verifies TOML output shape and
# idempotency of a repeated call.

CODEX_MCP_DIR="$TMPDIR/test-codex-mcp"
mkdir -p "$CODEX_MCP_DIR"

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp', 'unity-biome-mcp'], 'codex');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp', 'unity-biome-mcp'], 'codex');
" "$CODEX_MCP_DIR" > /dev/null 2>&1)

CODEX_TOML="$CODEX_MCP_DIR/.codex/config.toml"
assert_exists "$CODEX_TOML" ".codex/config.toml should exist after configureMcp"
assert_contains "$CODEX_TOML" '^\[mcp_servers\.context7\]$' \
  "codex toml should contain [mcp_servers.context7] section"
assert_contains "$CODEX_TOML" 'command = "uvx"' \
  "codex stdio server should have command = \"uvx\""
assert_contains "$CODEX_TOML" 'url = "https://mcp.context7.com/mcp"' \
  "codex http server context7 should have url = \"https://mcp.context7.com/mcp\""
assert_contains "$CODEX_TOML" '^\[mcp_servers\.UnityMCP\]$' \
  "codex toml should contain [mcp_servers.UnityMCP] section"
assert_contains "$CODEX_TOML" 'url = "http://127.0.0.1:8085/mcp"' \
  "codex http server should have url = \"http://127.0.0.1:8085/mcp\""
assert_not_contains "$CODEX_TOML" 'mcpServers' \
  "codex toml must not contain camelCase mcpServers token"

CONTEXT7_SECTIONS=$(grep -cE '^\[mcp_servers\.context7\]$' "$CODEX_TOML")
if [[ "$CONTEXT7_SECTIONS" -ne 1 ]]; then
  echo "Assertion failed: idempotency — expected 1 [mcp_servers.context7] section, got $CONTEXT7_SECTIONS"
  exit 1
fi

echo "  ✓ codex MCP config: stdio (unity-biome-mcp) + HTTP (context7, UnityMCP) written to .codex/config.toml (idempotent)"

# Claude regression: same discoveredServers must still produce valid JSON
# with camelCase mcpServers.<key>.command field.
CLAUDE_MCP_REGRESS_DIR="$TMPDIR/test-claude-mcp-regress"
mkdir -p "$CLAUDE_MCP_REGRESS_DIR"

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp'], 'claude');
" "$CLAUDE_MCP_REGRESS_DIR" > /dev/null 2>&1)

assert_exists "$CLAUDE_MCP_REGRESS_DIR/.mcp.json" "claude .mcp.json must exist (regression check)"

node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const errors = [];

  const ctx = c.mcpServers && c.mcpServers.context7;
  if (!ctx) errors.push('mcpServers.context7 missing — camelCase container or entry lost');
  else {
    if (ctx.type !== 'http') errors.push('context7.type expected \"http\", got ' + JSON.stringify(ctx.type));
    if (ctx.url !== 'https://mcp.context7.com/mcp')
      errors.push('context7.url expected \"https://mcp.context7.com/mcp\", got ' + JSON.stringify(ctx.url));
    if (!('_comment' in ctx)) errors.push('context7._comment missing — the API-key hint must reach the settings file');
  }

  if (errors.length > 0) {
    console.error('claude .mcp.json regression assertion failed:');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$CLAUDE_MCP_REGRESS_DIR/.mcp.json"

echo "  ✓ claude MCP config regression: .mcp.json stays camelCase JSON with mcpServers.context7 as http + hint"

# ─────────────────────────────────────────────────────
# Test 12b: OpenCode MCP config shape (mcp container, local type, command array, environment)
# ─────────────────────────────────────────────────────
# Drives configureMcp('opencode') directly, verifies the OpenCode JSON shape:
#   - top-level container `mcp` (not `mcpServers`)
#   - a local server: type === 'local', command === [cmd, ...args]
#   - a remote server: type === 'remote', url, no `command`, no `environment`
#   - environment preserved only when source `env` is non-empty
#   - existing non-mcp top-level keys survive the write (merge, not rewrite)
# Uses engine=godot so we can assert both the remote path (context7) and the
# local with-env path (coding-solo-godot-mcp).

OPENCODE_MCP_DIR="$TMPDIR/test-opencode-mcp"
mkdir -p "$OPENCODE_MCP_DIR"
OPENCODE_JSON="$OPENCODE_MCP_DIR/opencode.json"

# Pre-seed opencode.json with a non-mcp top-level key to assert preservation
# through configureMcp's upsert path.
cat > "$OPENCODE_JSON" << 'EOF'
{
  "theme": "dark",
  "customField": { "nested": "value" }
}
EOF

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('godot');
  await configureMcp(target, servers, ['context7', 'coding-solo-godot-mcp'], 'opencode');
  await configureMcp(target, servers, ['context7', 'coding-solo-godot-mcp'], 'opencode');
" "$OPENCODE_MCP_DIR" > /dev/null 2>&1)

assert_exists "$OPENCODE_JSON" "opencode.json should exist after configureMcp"

node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const errors = [];

  if (!c.mcp) errors.push('missing top-level mcp container');
  if ('mcpServers' in c) errors.push('mcpServers container must not exist for opencode');

  // Non-mcp top-level keys must survive the upsert
  if (c.theme !== 'dark') errors.push('top-level \"theme\" lost: ' + JSON.stringify(c.theme));
  if (!c.customField || c.customField.nested !== 'value')
    errors.push('top-level \"customField\" lost or mutated: ' + JSON.stringify(c.customField));

  const ctx = c.mcp && c.mcp.context7;
  if (!ctx) errors.push('context7 server missing');
  else {
    if (ctx.type !== 'remote') errors.push('context7.type expected remote, got ' + JSON.stringify(ctx.type));
    if ('command' in ctx) errors.push('context7.command must be absent on a remote entry, got ' + JSON.stringify(ctx.command));
    if (ctx.url !== 'https://mcp.context7.com/mcp')
      errors.push('context7.url expected https://mcp.context7.com/mcp, got ' + JSON.stringify(ctx.url));
    if (!('_comment' in ctx)) errors.push('context7._comment missing — the named passthrough must carry the hint through');
    if ('environment' in ctx) errors.push('context7.environment must be absent on a remote entry (no process to configure), got ' + JSON.stringify(ctx.environment));
  }

  const godot = c.mcp && c.mcp.godot;
  if (!godot) errors.push('godot server missing');
  else {
    if (godot.type !== 'local') errors.push('godot.type expected local, got ' + JSON.stringify(godot.type));
    if (JSON.stringify(godot.command) !== JSON.stringify(['npx', '@coding-solo/godot-mcp']))
      errors.push('godot.command wrong shape: ' + JSON.stringify(godot.command));

    // Per-key environment check (order-independent): ensures the writer preserves
    // every source env entry verbatim and does not inject or drop keys.
    const expectedEnv = { GODOT_PATH: '/path/to/godot', DEBUG: 'true' };
    if (!godot.environment || typeof godot.environment !== 'object' || Array.isArray(godot.environment)) {
      errors.push('godot.environment missing or wrong type: ' + JSON.stringify(godot.environment));
    } else {
      const actualKeys = Object.keys(godot.environment).sort();
      const expectedKeys = Object.keys(expectedEnv).sort();
      if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
        errors.push('godot.environment keys mismatch: expected ' + JSON.stringify(expectedKeys) + ', got ' + JSON.stringify(actualKeys));
      }
      for (const k of expectedKeys) {
        if (godot.environment[k] !== expectedEnv[k]) {
          errors.push('godot.environment.' + k + ' mismatch: expected ' + JSON.stringify(expectedEnv[k]) + ', got ' + JSON.stringify(godot.environment[k]));
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error('opencode mcp shape assertion failed:');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$OPENCODE_JSON"

# Idempotency: second configureMcp call above should leave exactly one context7 entry.
CTX_COUNT=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(Object.keys(c.mcp || {}).filter(k => k === 'context7').length);
" "$OPENCODE_JSON")
if [[ "$CTX_COUNT" -ne 1 ]]; then
  echo "Assertion failed: opencode idempotency — expected 1 context7 entry, got $CTX_COUNT"
  exit 1
fi

echo "  ✓ opencode MCP config: mcp container, remote + local types, command array, per-key environment, top-level preserved (idempotent)"

# ─────────────────────────────────────────────────────
# Test 12c: OpenCode MCP config writes HTTP servers as remote
# ─────────────────────────────────────────────────────
# UnityMCP is HTTP-only (type: 'http', url: ...). The writer now distinguishes
# two transports and translates an HTTP source into OpenCode's own remote shape
# (type: 'remote', url: ...) instead of declining to emit anything. There is no
# degradation in either direction: a remote entry never acquires an empty
# `command`, and a local entry is still built from `command`/`args`/`env`.
# This test pins the translation and, through the `command` absence check,
# keeps the original point of the block — HTTP must not become a broken local.

OPENCODE_HTTP_DIR="$TMPDIR/test-opencode-mcp-http-remote"
mkdir -p "$OPENCODE_HTTP_DIR"

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp'], 'opencode');
" "$OPENCODE_HTTP_DIR" > /dev/null 2>&1)

OPENCODE_HTTP_JSON="$OPENCODE_HTTP_DIR/opencode.json"
assert_exists "$OPENCODE_HTTP_JSON" "opencode.json should exist after unity+opencode configureMcp"

node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const errors = [];

  if (!c.mcp) errors.push('missing top-level mcp container');

  const unity = c.mcp && c.mcp.UnityMCP;
  if (!unity) errors.push('HTTP UnityMCP must be written as remote, not skipped');
  else {
    if (unity.type !== 'remote') errors.push('UnityMCP.type expected remote, got ' + JSON.stringify(unity.type));
    if (unity.url !== 'http://127.0.0.1:8085/mcp')
      errors.push('UnityMCP.url expected http://127.0.0.1:8085/mcp, got ' + JSON.stringify(unity.url));
    if ('command' in unity)
      errors.push('UnityMCP.command must be absent — HTTP must not degrade into a local entry, got ' + JSON.stringify(unity.command));
  }

  const ctx = c.mcp && c.mcp.context7;
  if (!ctx) errors.push('context7 must be written as remote, not skipped');
  else {
    if (ctx.type !== 'remote') errors.push('context7.type expected remote, got ' + JSON.stringify(ctx.type));
    if ('command' in ctx)
      errors.push('context7.command must be absent on a remote entry, got ' + JSON.stringify(ctx.command));
  }

  if (errors.length > 0) {
    console.error('opencode http-remote assertion failed:');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$OPENCODE_HTTP_JSON"

echo "  ✓ opencode MCP config: HTTP servers (UnityMCP, context7) written as remote, never as local with an empty command"

# ─────────────────────────────────────────────────────
# Test 12d: Antigravity MCP config shape (serverUrl transform, type stripped)
# ─────────────────────────────────────────────────────
# Drives configureMcp('antigravity') directly, verifies the AntigravityMcpWriter
# transform: naive JSON passthrough (mcpServers container, same as Claude/Cursor)
# except HTTP servers get `type` stripped and `url` renamed to `serverUrl` (the
# only schema Antigravity's client understands is `{ command, args, env }` stdio
# or `{ serverUrl }` remote — never `{ type, url }`).
# Uses engine=unity for the type/url→serverUrl case (UnityMCP), engine=godot for
# the env-passthrough case (coding-solo, code "godot"), same split as the
# OpenCode block above.

ANTIGRAVITY_MCP_DIR="$TMPDIR/test-antigravity-mcp"
mkdir -p "$ANTIGRAVITY_MCP_DIR/.agents"
ANTIGRAVITY_MCP_JSON="$ANTIGRAVITY_MCP_DIR/.agents/mcp_config.json"

# Pre-seed with a non-mcpServers top-level key to assert preservation through
# configureMcp's upsert path (merge, not overwrite — the invariant the OpenCode
# regression patch 2026-04-19-11.25.md exists to guard against).
cat > "$ANTIGRAVITY_MCP_JSON" << 'EOF'
{
  "theme": "dark",
  "customField": { "nested": "value" }
}
EOF

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp'], 'antigravity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp'], 'antigravity');
" "$ANTIGRAVITY_MCP_DIR" > /dev/null 2>&1)

assert_exists "$ANTIGRAVITY_MCP_JSON" ".agents/mcp_config.json should exist after configureMcp"

node -e "
  const fs = require('fs');
  const c = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  const errors = [];

  if (!c.mcpServers) errors.push('missing top-level mcpServers container');

  // Non-mcpServers top-level keys must survive the upsert
  if (c.theme !== 'dark') errors.push('top-level \"theme\" lost: ' + JSON.stringify(c.theme));
  if (!c.customField || c.customField.nested !== 'value')
    errors.push('top-level \"customField\" lost or mutated: ' + JSON.stringify(c.customField));

  const ctx = c.mcpServers && c.mcpServers.context7;
  if (!ctx) errors.push('context7 server missing');
  else {
    if (ctx.serverUrl !== 'https://mcp.context7.com/mcp')
      errors.push('context7.serverUrl expected https://mcp.context7.com/mcp, got ' + JSON.stringify(ctx.serverUrl));
    if ('type' in ctx) errors.push('context7.type must be stripped, got ' + JSON.stringify(ctx.type));
    if ('url' in ctx) errors.push('context7.url must be renamed to serverUrl, not left in place');
    if (!('_comment' in ctx)) errors.push('context7._comment missing — the passthrough writer must carry the hint through verbatim');
    if ('env' in ctx) errors.push('context7.env must be absent when source has no env');
  }

  const unity = c.mcpServers && c.mcpServers.UnityMCP;
  if (!unity) errors.push('UnityMCP server missing');
  else {
    if (unity.serverUrl !== 'http://127.0.0.1:8085/mcp')
      errors.push('UnityMCP.serverUrl wrong: ' + JSON.stringify(unity.serverUrl));
    if ('type' in unity) errors.push('UnityMCP.type must be stripped');
    if ('url' in unity) errors.push('UnityMCP.url must be renamed to serverUrl, not left in place');
  }

  if (errors.length > 0) {
    console.error('antigravity mcp shape assertion failed:');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$ANTIGRAVITY_MCP_JSON"

# Idempotency: second configureMcp call above should leave exactly one context7 entry.
ANTIGRAVITY_CTX_COUNT=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  console.log(Object.keys(c.mcpServers || {}).filter(k => k === 'context7').length);
" "$ANTIGRAVITY_MCP_JSON")
if [[ "$ANTIGRAVITY_CTX_COUNT" -ne 1 ]]; then
  echo "Assertion failed: antigravity idempotency — expected 1 context7 entry, got $ANTIGRAVITY_CTX_COUNT"
  exit 1
fi

echo "  ✓ antigravity MCP config: mcpServers container, serverUrl transform, type/url stripped, top-level preserved (idempotent)"

# Separate engine=godot run: neither context7 nor coding-solo-godot-mcp carries a
# `type`/`url` field, so this exercises naive env passthrough (no key renaming,
# unlike toml-writer.ts's sanitizeEnv/http_headers rename).
ANTIGRAVITY_MCP_DIR2="$TMPDIR/test-antigravity-mcp-env"
mkdir -p "$ANTIGRAVITY_MCP_DIR2"

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('godot');
  await configureMcp(target, servers, ['context7', 'coding-solo-godot-mcp'], 'antigravity');
" "$ANTIGRAVITY_MCP_DIR2" > /dev/null 2>&1)

ANTIGRAVITY_MCP_JSON2="$ANTIGRAVITY_MCP_DIR2/.agents/mcp_config.json"
assert_exists "$ANTIGRAVITY_MCP_JSON2" ".agents/mcp_config.json should exist after godot+antigravity configureMcp"

node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const errors = [];

  const godot = c.mcpServers && c.mcpServers.godot;
  if (!godot) errors.push('godot server missing');
  else {
    const expectedEnv = { GODOT_PATH: '/path/to/godot', DEBUG: 'true' };
    if (!godot.env || typeof godot.env !== 'object' || Array.isArray(godot.env)) {
      errors.push('godot.env missing or wrong type: ' + JSON.stringify(godot.env));
    } else {
      const actualKeys = Object.keys(godot.env).sort();
      const expectedKeys = Object.keys(expectedEnv).sort();
      if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys)) {
        errors.push('godot.env keys mismatch: expected ' + JSON.stringify(expectedKeys) + ', got ' + JSON.stringify(actualKeys));
      }
      for (const k of expectedKeys) {
        if (godot.env[k] !== expectedEnv[k]) {
          errors.push('godot.env.' + k + ' mismatch: expected ' + JSON.stringify(expectedEnv[k]) + ', got ' + JSON.stringify(godot.env[k]));
        }
      }
    }
  }

  if (errors.length > 0) {
    console.error('antigravity env passthrough assertion failed:');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$ANTIGRAVITY_MCP_JSON2"

echo "  ✓ antigravity MCP config: env passthrough (no key renaming) for the godot server"

# ─────────────────────────────────────────────────────
# Test 12e: a DESELECTED MCP server loses its settings entry
# ─────────────────────────────────────────────────────
# The re-init path, and the one shape of selection change `configureMcp` could
# not see. Its loop runs over the NEW selection, so the only removal it could
# ever reach was "same fileId, moved code". A server DROPPED from the selection
# is visited by nothing: its entry survived, the incoming server was registered
# beside it, and the project ended up declaring two engine MCPs at once — both
# advertising the same tools, with the grants of the one nobody selected still
# live in the settings file.
#
# Driven through configureMcp directly, like Tests 12–12d: the wizard is
# interactive and has no non-TTY driver, and `update` cannot express this case at
# all (it derives both the selection and `storedCodes` from one
# `config.mcp.servers`, so no fileId can be stored and unselected in the same
# run). The shipped catalog is read, never doctored — that is the Test 30h
# distinction, not this one.
#
# Four assertions over two defects that shipped together:
#   1-3. the deselected entry is gone, the incoming one is present, and a server
#        the USER added by hand is untouched — the sweep must not become a
#        "delete everything we did not write" pass.
#   4.   deselecting the LAST server still reaches the disk. The write used to be
#        gated on `configuredFileIds.length > 0`, so an empty selection wrote
#        nothing and threw the removal away — a removal that only persists while
#        some other server happens to survive is not a removal.

MCP_DESELECT_DIR="$TMPDIR/test-mcp-deselect"
mkdir -p "$MCP_DESELECT_DIR"
MCP_DESELECT_JSON="$MCP_DESELECT_DIR/.mcp.json"

# Run 1 — the user picks biome. `storedCodes` is empty: nothing registered yet.
(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'unity-biome-mcp'], 'claude', new Set(), {});
" "$MCP_DESELECT_DIR" > /dev/null 2>&1)

assert_exists "$MCP_DESELECT_JSON" ".mcp.json must exist after the first configureMcp"
assert_contains "$MCP_DESELECT_JSON" '"unity-biome-mcp"' \
  "run 1 registers the selected engine server"

# A server the user added themselves. It is in no catalog and in no stored map,
# so nothing may touch it — this is what separates the sweep from a wipe.
node -e "
  const fs = require('fs'); const p = process.argv[1];
  const c = JSON.parse(fs.readFileSync(p, 'utf8'));
  c.mcpServers['my-own-server'] = { command: 'node', args: ['server.js'] };
  fs.writeFileSync(p, JSON.stringify(c, null, 2) + '\n');
" "$MCP_DESELECT_JSON"

# Run 2 — re-init, the user switches to coplay. `storedCodes` is the map as it
# stands on disk BEFORE this run, exactly what init hands over from
# `existingConfig.mcp.servers` (saveConfig runs after the reconcile, not before).
(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, ['context7', 'coplay-unity-mcp'], 'claude', new Set(), {
    'context7': 'context7',
    'unity-biome-mcp': 'unity-biome-mcp',
  });
" "$MCP_DESELECT_DIR" > /dev/null 2>&1)

node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const keys = Object.keys(c.mcpServers || {});
  const errors = [];

  if (keys.includes('unity-biome-mcp'))
    errors.push('the deselected server is still registered — the new selection was added BESIDE it, not in its place');
  if (!keys.includes('UnityMCP'))
    errors.push('the newly selected server (coplay, code UnityMCP) is missing');
  if (!keys.includes('context7'))
    errors.push('a server that stayed selected was dropped');
  if (!keys.includes('my-own-server'))
    errors.push('a server the user added by hand was removed — the sweep must only clear what UniKit itself registered');

  if (errors.length > 0) {
    console.error('mcp deselect assertion failed (keys: ' + JSON.stringify(keys) + '):');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$MCP_DESELECT_JSON"

# Run 3 — deselect everything. The write gate, not the sweep, is the object here.
(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(target, servers, [], 'claude', new Set(), {
    'context7': 'context7',
    'coplay-unity-mcp': 'UnityMCP',
  });
" "$MCP_DESELECT_DIR" > /dev/null 2>&1)

node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const keys = Object.keys(c.mcpServers || {});
  const errors = [];

  if (keys.includes('UnityMCP') || keys.includes('context7'))
    errors.push('deselecting the LAST server never reached the disk — the write is still gated on having configured something');
  if (!keys.includes('my-own-server'))
    errors.push('the user-added server did not survive the empty selection');

  if (errors.length > 0) {
    console.error('mcp deselect-all assertion failed (keys: ' + JSON.stringify(keys) + '):');
    errors.forEach(e => console.error('  - ' + e));
    process.exit(1);
  }
" "$MCP_DESELECT_JSON"

echo "  ✓ mcp deselect: dropped servers lose their entry (incl. the last one), selected and user-added servers survive"

# ─────────────────────────────────────────────────────
# Test 13: Codex MCP rules injection (skill frontmatter)
# ─────────────────────────────────────────────────────
# Uses a dedicated project dir (NOT the Test 3 CODEX_DIR, which is pinned
# to mcp.servers = {} and carries the Codex-rewrite assertions). Here we
# enable context7 in the config and verify collectMcpRules +
# injectToolsIntoSkillFrontmatter work format-agnostically for codex.

CODEX_MCP_RULES_DIR="$TMPDIR/test-codex-mcp-rules"
mkdir -p "$CODEX_MCP_RULES_DIR"

cat > "$CODEX_MCP_RULES_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7" } },
  "agents": [
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$CODEX_MCP_RULES_DIR"

seed_rule "$CODEX_MCP_RULES_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$CODEX_MCP_RULES_DIR"

CODEX_UNIKIT_SKILL="$CODEX_MCP_RULES_DIR/.codex/skills/unikit/SKILL.md"
assert_exists "$CODEX_UNIKIT_SKILL" "codex unikit SKILL.md should exist after update"
assert_contains "$CODEX_UNIKIT_SKILL" 'mcp__context7__resolve-library-id' \
  "codex unikit frontmatter should include context7 resolve-library-id tool"
assert_contains "$CODEX_UNIKIT_SKILL" 'mcp__context7__query-docs' \
  "codex unikit frontmatter should include context7 query-docs tool"

echo "  ✓ codex MCP rules: context7 tool ids injected into .codex/skills/unikit/SKILL.md"

# ─────────────────────────────────────────────────────
# Test 13b: engine-bridges rules-tree delivery (populated selection)
# ─────────────────────────────────────────────────────
# The two smoke fixtures above both pin mcp.servers = {}, so they only exercise the
# no-selection branch (Test 1b-mcp). This fixture selects unity-biome-mcp — one of
# the servers carrying a `rules` pointer — and asserts the whole delivery contract: the
# tree arrives, every file carries the provenance stamp, and nothing about the
# server's capabilities rides along with it.
#
# The stamp assertions are the load-bearing ones. `bridge:` is what a skill compares
# the header of the bridge's notes against to tell a finding about this bridge
# from one inherited from another, so a stamp that silently stops being written turns
# that check into a no-op rather than a failure. It is also the WHOLE stamp: `version:`
# and `delivered:` were removed, and the negative asserts below are what keep them out.
# NOTE: this project is installed via run_update, so the branch under test is the
# update.ts wiring; the init.ts call site is covered by the static grep guard in
# test-skills.sh Part 6.

MCP_SHARDS_DIR="$TMPDIR/test-mcp-shards"
mkdir -p "$MCP_SHARDS_DIR"

cat > "$MCP_SHARDS_DIR/.unikit.json" << 'EOF'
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
      "installedSkills": ["unikit-implement", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$MCP_SHARDS_DIR"

seed_rule "$MCP_SHARDS_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$MCP_SHARDS_DIR"

MCP_BRIDGES_BASE="$MCP_SHARDS_DIR/.unikit/system/engine-bridges"
MCP_RULES_BASE="$MCP_BRIDGES_BASE/unity-biome-mcp"
MCP_RULES_INDEX="$MCP_RULES_BASE/INDEX.md"

assert_exists "$MCP_RULES_INDEX" \
  "engine-bridges/unity-biome-mcp/INDEX.md delivered for the selected bridge's rules tree"
assert_exists "$MCP_RULES_BASE/verification.md" \
  "engine-bridges/unity-biome-mcp/verification.md delivered alongside the INDEX"
assert_not_exists "$MCP_SHARDS_DIR/.unikit/system/engine-mcp" \
  "the 2.x engine-mcp dir is not delivered"

# BRIDGES.md: the answer to "is a bridge configured?" — the set, the package's default order and a block per bridge.
MCP_BRIDGES_MANIFEST="$MCP_BRIDGES_BASE/BRIDGES.md"
assert_exists "$MCP_BRIDGES_MANIFEST" "BRIDGES.md delivered for the selected bridge"
assert_contains "$MCP_BRIDGES_MANIFEST" '^## unity-biome-mcp$' "BRIDGES.md has a block for the selected bridge"
assert_contains "$MCP_BRIDGES_MANIFEST" '^\| 1 \| unity-biome-mcp \| mcp \|$' "BRIDGES.md gives the default order of the selection as a numbered table"
assert_contains "$MCP_BRIDGES_MANIFEST" '^\| rules \| \.unikit/system/engine-bridges/unity-biome-mcp/INDEX\.md \|$' \
  "BRIDGES.md points at the bridge's rules tree"
assert_not_contains "$MCP_BRIDGES_MANIFEST" 'coplay' "BRIDGES.md lists only what the project selected"

# The stamp: provenance of THIS copy, and nothing else.
assert_contains "$MCP_RULES_INDEX" '^\| bridge \| unity-biome-mcp \|$' \
  "delivered rules file carries the bridge id it came from"
assert_not_contains "$MCP_RULES_INDEX" '^server:' \
  "the 2.x stamp key is gone"
assert_contains "$MCP_RULES_INDEX" 'not here' \
  "delivered rules file says where to fix it (the source tree, not this copy)"

# The negative half. The retired shard header shipped both banned genres into every
# project: a count of how many servers share a defect, and a doctrine about tool-name
# lists. Neither may come back through the stamp.
assert_not_contains "$MCP_RULES_BASE/verification.md" '[0-9]+ of (the )?[0-9]+' \
  "no server counter in a delivered rules file"

# `version:` and `delivered:` are guarded by their ABSENCE, which is stricter than any
# assert on their contents and is the only thing that stops either coming back silently
# in a later commit. Both were removed for reasons a future reader will not have in
# front of them: the version fed a comparison whose two sides came from the same package
# constant, and the delivery date was the one field that changed on every run, producing
# a one-line diff on every file of the tree that nothing read. Their absence is also what
# makes a delivered file byte-identical between runs, so an unexpected diff is a signal.
assert_not_contains "$MCP_RULES_INDEX" '^version:' \
  "no version line in the delivery stamp"
assert_not_contains "$MCP_RULES_INDEX" '^delivered:' \
  "no delivery date in the delivery stamp"

# SV-3 with a bridge: engine-bridges/ and BRIDGES.md are the rows system_engine_bridges_dir and
# engine_bridges_manifest, and they exist exactly because this project selected a bridge.
assert_system_tree "$MCP_SHARDS_DIR" yes "system tree matches the variable registry (engine-bridge layer delivered)"

echo "  ✓ engine-bridges: biome rules tree delivered (INDEX + verification) with BRIDGES.md, stamped with the bridge id alone, no counters"

# ─────────────────────────────────────────────────────
# Test 13c: an engine bridge that ships NO rules tree — nothing degrades
# ─────────────────────────────────────────────────────
# Invariant 3 at the install layer: no rules ≠ no rights. A server without a tree has to
# be indistinguishable from a well-behaved install except for one absent directory. The
# failure it guards is a plausible one: a delivery step that reads "no tree" as
# "misconfigured server" and drops the MCP config, the grants, or both. That would look
# like a clean install and silently disable editor work — the exact shape of degradation
# the rules architecture forbids.
#
# It runs against a FIXTURE catalog whose engine carries BOTH kinds of server, one with a
# tree and one without, and the treeless one is selected here. That is what gives the
# claim its force: an assertion that passed merely because the engine has no MCP at all
# would prove nothing. Reading it off the shipped catalog instead would tie the test to
# which servers happen to ship a tree today, and it would go quietly weaker — or quietly
# vacuous — the next time that changes.

use_fake_mcp_catalog two-unity-servers

MCP_NOTREE_DIR="$TMPDIR/test-mcp-no-rules-tree"
mkdir -p "$MCP_NOTREE_DIR"

cat > "$MCP_NOTREE_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "fixture-treeless-mcp": "FixtureTreeless" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement", "unikit-verify", "unikit-memory"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$MCP_NOTREE_DIR"

seed_rule "$MCP_NOTREE_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$MCP_NOTREE_DIR"

# The one visible difference: no tree to deliver, so no directory for the bridge. Absent, not
# empty — an empty directory would read to a skill as a tree whose files failed to arrive.
# BRIDGES.md is still written: it is how a skill learns that the bridge is configured, and it
# says plainly that this one has no tree.
assert_not_exists "$MCP_NOTREE_DIR/.unikit/system/engine-bridges/fixture-treeless-mcp" \
  "no rules tree for the selected bridge leaves its engine-bridges dir absent (not empty)"
assert_not_exists "$MCP_NOTREE_DIR/.unikit/system/engine-bridges/fixture-treed-mcp" \
  "the tree of the sibling bridge that was NOT selected is not delivered"
assert_contains "$MCP_NOTREE_DIR/.unikit/system/engine-bridges/BRIDGES.md" '^## fixture-treeless-mcp$' \
  "BRIDGES.md lists the selected bridge although it ships no tree"
assert_contains "$MCP_NOTREE_DIR/.unikit/system/engine-bridges/BRIDGES.md" '^\| rules \| none \|$' \
  "BRIDGES.md says the bridge has no rules tree"

# ...and nothing else differs. The selection is still live, and the mechanical evidence
# of that is the GRANTS: `update` never rewrites the MCP config itself (configureMcp is
# driven by the init wizard, covered separately in Test 12), but it does re-run the
# frontmatter injection from `mcp.servers` on every run. A server the delivery step had
# written off would inject nothing, and its tools would be unreachable no matter what
# .mcp.json still said.
assert_contains "$MCP_NOTREE_DIR/.claude/skills/unikit-implement/SKILL.md" 'mcp__FixtureTreeless__' \
  "tool grants are injected for a server that ships no rules tree"
assert_contains "$MCP_NOTREE_DIR/.claude/skills/unikit-verify/SKILL.md" 'mcp__FixtureTreeless__' \
  "the verify skill keeps its grants too (both sides of the pipeline stay live)"

# ...layer A still arrives, and it is what carries the obligations when a tree does not:
assert_exists "$MCP_NOTREE_DIR/.unikit/system/dev-principles.md" \
  "dev-principles.md is delivered regardless of whether the server has a rules tree"

# ...and the unrelated per-skill assets are untouched by the rules-tree cutover. The
# scripts/ subdir is the one non-markdown payload any skill ships, so it is the first
# thing a change to the delivery loop would break.
assert_exists "$MCP_NOTREE_DIR/.claude/skills/unikit-memory/scripts/material-prep.py" \
  "the scripts/ subdir still ships (the rules-tree cutover did not touch skill assets)"

# The strong form, and the reason this test uses a fixture catalog rather than the shipped
# one. The invariant is "no rules tree ≠ no rights", and it is only worth anything when the
# same ENGINE also has a server that DOES ship a tree: an assertion that passed merely
# because the engine has no MCP at all would prove nothing. The fixture holds both, so the
# claim survives the shipped catalog changing under it.
#
# Asserted through the `rules` POINTER, not by the existence of a tree directory. Measured:
# with `rules` deleted from fixture-treed-mcp.json the engine carries zero treed servers,
# yet a bare `assert_exists` on .../rules/fixture-treed-mcp/INDEX.md still passed — the
# orphaned directory outlives the pointer, so the guard would keep confirming an invariant
# the fixture had stopped satisfying. Same shape Part 5b uses on the shipped configs.
MCP_NOTREE_TREED_JSON="$(fake_mcp_catalog_path two-unity-servers)/engine-bridges/unity/fixture-treed-mcp.json"
if ! MCP_NOTREE_TREED_JSON="$MCP_NOTREE_TREED_JSON" node -e "
    const fs = require('fs'), path = require('path');
    const p = process.env.MCP_NOTREE_TREED_JSON;
    const m = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!m.rules) process.exit(1);
    process.exit(fs.existsSync(path.join(path.dirname(p), m.rules, 'INDEX.md')) ? 0 : 1);
"; then
  echo "Assertion failed: the fixture engine no longer carries a server WITH a rules tree"
  echo "  (a treeless bridge whose tree dir is absent proves nothing unless a sibling"
  echo "   server in the SAME engine ships a tree — that contrast is the whole test)"
  echo "  File: $MCP_NOTREE_TREED_JSON"
  exit 1
fi

unuse_fake_mcp_catalog

# SV-3 after `update` with a treeless bridge: BRIDGES.md and its directory are there, because a bridge is selected.
assert_system_tree "$MCP_NOTREE_DIR" yes "system tree matches the variable registry (treeless engine bridge, after update)"
echo "  ✓ engine-bridges: a bridge with no rules tree degrades nothing (grants, layer A, skill assets)"

# ─────────────────────────────────────────────────────
# Test 14: resolveExistingEngine verdict matrix (wizard engine reuse)
# ─────────────────────────────────────────────────────
# Pure-function contract for the init wizard Step 2 skip: the exported
# helper must return 'use' for known engine ids, 'reselect' for unknown
# ids (with an ASCII-dashed warning the user can recognize), and 'prompt'
# for fresh inits. We import from ./dist/cli/wizard/prompts.js via
# `node --input-type=module -e` and capture JSON on stdout; stderr is
# suppressed because the module side-effects (inquirer / chalk / mcp.js)
# are not part of this contract. Pattern mirrors Test 10 / 12.

RESOLVE_USE=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { resolveExistingEngine } = await import('./dist/cli/wizard/prompts.js');
  process.stdout.write(JSON.stringify(resolveExistingEngine('unity')));
" 2>/dev/null)

if [[ "$RESOLVE_USE" != *'"action":"use"'* ]] || [[ "$RESOLVE_USE" != *'"engine":"unity"'* ]]; then
  echo "Assertion failed: resolveExistingEngine('unity') should be {action:'use', engine:'unity'}, got: $RESOLVE_USE"
  exit 1
fi

echo "  ✓ resolveExistingEngine('unity') -> action=use, engine=unity"

# The ASCII-only regex check runs inside node because JSON.stringify does
# NOT escape BMP characters (e.g. an em-dash stays as raw UTF-8, NOT as
# '\u2014'), so a bash pattern match against '\u2014' would never fire.
# The node script sets a sentinel prefix on failure; bash then detects it.
RESOLVE_RESELECT=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { resolveExistingEngine } = await import('./dist/cli/wizard/prompts.js');
  const r = resolveExistingEngine('does-not-exist');
  if (r.action === 'reselect' && /[^\x00-\x7F]/.test(r.warning)) {
    process.stdout.write('NON_ASCII_WARNING:' + JSON.stringify(r));
  } else {
    process.stdout.write(JSON.stringify(r));
  }
" 2>/dev/null)

if [[ "$RESOLVE_RESELECT" == NON_ASCII_WARNING:* ]]; then
  echo "Assertion failed: reselect warning contains non-ASCII characters (em-dash regression?): $RESOLVE_RESELECT"
  exit 1
fi
if [[ "$RESOLVE_RESELECT" != *'"action":"reselect"'* ]]; then
  echo "Assertion failed: resolveExistingEngine('does-not-exist') should have action='reselect', got: $RESOLVE_RESELECT"
  exit 1
fi
if [[ "$RESOLVE_RESELECT" != *'Unknown engine'* ]]; then
  echo "Assertion failed: reselect warning should contain 'Unknown engine', got: $RESOLVE_RESELECT"
  exit 1
fi
if [[ "$RESOLVE_RESELECT" != *'--'* ]]; then
  echo "Assertion failed: reselect warning should contain ASCII '--' separator, got: $RESOLVE_RESELECT"
  exit 1
fi

echo "  ✓ resolveExistingEngine('does-not-exist') -> action=reselect, ASCII-only warning, contains 'Unknown engine' + '--'"

RESOLVE_PROMPT=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { resolveExistingEngine } = await import('./dist/cli/wizard/prompts.js');
  process.stdout.write(JSON.stringify(resolveExistingEngine(null)));
" 2>/dev/null)

if [[ "$RESOLVE_PROMPT" != *'"action":"prompt"'* ]]; then
  echo "Assertion failed: resolveExistingEngine(null) should be {action:'prompt'}, got: $RESOLVE_PROMPT"
  exit 1
fi

echo "  ✓ resolveExistingEngine(null) -> action=prompt (fresh init)"

# Whitespace tolerance: loadConfig does not trim .unikit.json.engine, so the
# resolver must accept ' unity ' and normalize it to the trimmed id.
RESOLVE_TRIMMED=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { resolveExistingEngine } = await import('./dist/cli/wizard/prompts.js');
  process.stdout.write(JSON.stringify(resolveExistingEngine(' unity ')));
" 2>/dev/null)

if [[ "$RESOLVE_TRIMMED" != *'"action":"use"'* ]] || [[ "$RESOLVE_TRIMMED" != *'"engine":"unity"'* ]]; then
  echo "Assertion failed: resolveExistingEngine(' unity ') should be {action:'use', engine:'unity'} after trim, got: $RESOLVE_TRIMMED"
  exit 1
fi

echo "  ✓ resolveExistingEngine(' unity ') -> action=use, engine=unity (trim applied)"

# ─────────────────────────────────────────────────────
# Test 14b: MCP picker pre-selection (wizard remembers the previous choice)
# ─────────────────────────────────────────────────────
# The wizard is interactive and never runs in this smoke, so the contract is
# tested through the exported pure helpers instead of the prompt:
#   sortMcpChoices        — order asc, missing order last, ties by fileId
#   isMcpPreselected      — universal checkbox: null = fresh (all checked), array = mirror
#   defaultBridgeIds      — bridge checkbox on a fresh install: the first bridge of the package order
#   isBridgePreselected   — bridge checkbox: null = the defaults, array = mirror (empty = none)
# The regression this guards: the engine's servers used to be a radio with a Skip, and a blind
# Enter on re-init would silently swap the engine MCP. They are a checkbox group now, and a
# re-init must show what the project had, not the defaults.

MCP_DEFAULTS=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { sortMcpChoices, isMcpPreselected, defaultBridgeIds, isBridgePreselected } =
    await import('./dist/cli/wizard/prompts.js');
  const { parseMcpServerEntry } = await import('./dist/core/mcp-schema.js');
  const parsePreselect = (value) => parseMcpServerEntry(
    { key: 'github', code: 'github', fullName: 'GitHub', shortName: 'GitHub', config: { type: 'http', url: 'https://example.test' }, preselect: value },
    '.', 'github.json');

  // Deliberately supplied out of order, with one entry carrying no \`order\`.
  const group = sortMcpChoices([
    { fileId: 'coplay-unity-mcp', fullName: 'Coplay', shortName: 'Coplay', isEngine: true, order: 2 },
    { fileId: 'zz-no-order',      fullName: 'NoOrder', shortName: 'NoOrder', isEngine: true },
    { fileId: 'unity-biome-mcp',  fullName: 'Biome', shortName: 'Biome',  isEngine: true, order: 1 },
  ]);

  process.stdout.write(JSON.stringify({
    sorted:        group.map(e => e.fileId),
    bridgeDefault: [...defaultBridgeIds(group)],
    cliOnlyDefault: [...defaultBridgeIds([{ fileId: 'cli-a', fullName: 'A', shortName: 'A', isEngine: true, kind: 'cli', order: 1 }])],
    bridgeFresh:       isBridgePreselected('unity-biome-mcp', null, defaultBridgeIds(group)),
    bridgeFreshOther:  isBridgePreselected('coplay-unity-mcp', null, defaultBridgeIds(group)),
    bridgeReinit:      isBridgePreselected('coplay-unity-mcp', ['coplay-unity-mcp'], defaultBridgeIds(group)),
    bridgeReinitOther: isBridgePreselected('unity-biome-mcp', ['coplay-unity-mcp'], defaultBridgeIds(group)),
    bridgeEmpty:       isBridgePreselected('unity-biome-mcp', [], defaultBridgeIds(group)),
    freshChecked:  isMcpPreselected('context7', null),
    reinitChecked: isMcpPreselected('context7', ['context7']),
    reinitUnchecked: isMcpPreselected('context7', ['something-else']),
    preselectFresh:  isMcpPreselected('github', null, false),
    preselectAbsent: isMcpPreselected('github', null),
    preselectReinit: isMcpPreselected('github', ['github'], false),
    parsedJunkHasPreselect: 'preselect' in parsePreselect('no'),
    parsedFalse: parsePreselect(false).preselect,
  }));
" 2>/dev/null)

if [[ "$MCP_DEFAULTS" != *'"sorted":["unity-biome-mcp","coplay-unity-mcp","zz-no-order"]'* ]]; then
  echo "Assertion failed: sortMcpChoices should order by order asc with missing last, got: $MCP_DEFAULTS"
  exit 1
fi
# A fresh install checks only the first bridge of the package order, including a CLI bridge.
# A re-init mirrors the previous choice,
# and an EMPTY previous choice is not a fresh install.
if [[ "$MCP_DEFAULTS" != *'"bridgeDefault":["unity-biome-mcp"]'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"cliOnlyDefault":["cli-a"]'* ]]; then
  echo "Assertion failed: defaultBridgeIds must give only the first bridge regardless of kind, got: $MCP_DEFAULTS"
  exit 1
fi
if [[ "$MCP_DEFAULTS" != *'"bridgeFresh":true'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"bridgeFreshOther":false'* ]]; then
  echo "Assertion failed: a fresh install must check the default bridge and not the other, got: $MCP_DEFAULTS"
  exit 1
fi
if [[ "$MCP_DEFAULTS" != *'"bridgeReinit":true'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"bridgeReinitOther":false'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"bridgeEmpty":false'* ]]; then
  echo "Assertion failed: a re-init must mirror the previous bridges (an empty array checks none), got: $MCP_DEFAULTS"
  exit 1
fi
if [[ "$MCP_DEFAULTS" != *'"freshChecked":true'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"reinitChecked":true'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"reinitUnchecked":false'* ]]; then
  echo "Assertion failed: isMcpPreselected contract broken (null=all checked, array=mirror), got: $MCP_DEFAULTS"
  exit 1
fi

# The catalog's `preselect: false` keeps a token-requiring server unchecked on a fresh
# install only; a re-init still mirrors the previous choice. A non-boolean is dropped by
# the parser, silently, like every optional field there.
if [[ "$MCP_DEFAULTS" != *'"preselectFresh":false'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"preselectAbsent":true'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"preselectReinit":true'* ]]; then
  echo "Assertion failed: isMcpPreselected preselect contract broken (false=unchecked on fresh, absent=checked, re-init mirrors), got: $MCP_DEFAULTS"
  exit 1
fi
if [[ "$MCP_DEFAULTS" != *'"parsedJunkHasPreselect":false'* ]] \
   || [[ "$MCP_DEFAULTS" != *'"parsedFalse":false'* ]]; then
  echo "Assertion failed: parseMcpServerEntry must keep preselect:false and drop a non-boolean preselect, got: $MCP_DEFAULTS"
  exit 1
fi

echo "  ✓ MCP picker pre-selection: sorted by order, re-init restores both groups, a fresh install checks the first bridge, preselect:false stays unchecked"

# ─────────────────────────────────────────────────────
# Test 14c: configByPlatform resolution writes a token-free command
# ─────────────────────────────────────────────────────
# Fennara is the only config shipping configByPlatform and NO plain `config`:
# its binary lives at a different absolute path on each OS. Two things must hold
# after configureMcp — the server appears at all (the scanMcpDirectory relaxation
# that stopped requiring `config`), and the persisted command carries no
# unexpanded `{{...}}` token.
# The assertion is deliberately platform-agnostic: it checks for the ABSENCE of
# tokens, never for a concrete path, so it holds on all three platforms.

FENNARA_MCP_DIR="$TMPDIR/test-fennara-mcp"
mkdir -p "$FENNARA_MCP_DIR"

(cd "$ROOT_DIR" && node --input-type=module -e "
  const target = process.argv[1];
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('godot');
  await configureMcp(target, servers, ['fennara-godot-mcp'], 'claude');
" "$FENNARA_MCP_DIR" > /dev/null 2>&1)

FENNARA_JSON="$FENNARA_MCP_DIR/.mcp.json"
assert_exists "$FENNARA_JSON" "fennara (configByPlatform-only) must reach the writer and produce .mcp.json"
assert_contains "$FENNARA_JSON" 'fennara' "fennara must be written under its vendor code"
assert_not_contains "$FENNARA_JSON" '\{\{' \
  "resolved fennara config must contain no unexpanded {{...}} token"

FENNARA_CMD=$(node -e "
  const c = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
  const s = c.mcpServers && c.mcpServers.fennara;
  console.log(s && s.command ? s.command : 'missing');
" "$FENNARA_JSON")

if [[ "$FENNARA_CMD" == "missing" ]] || [[ "$FENNARA_CMD" != *"fennara-mcp"* ]]; then
  echo "Assertion failed: fennara resolved command should point at a fennara-mcp binary, got \"$FENNARA_CMD\""
  exit 1
fi

echo "  ✓ configByPlatform: fennara resolves to a token-free absolute command for $(node -p 'process.platform')"

# ─────────────────────────────────────────────────────
# Test 14d: GitHub MCP selected — every agent gets its own env reference syntax, and
# only unikit-pr gets the grants
# ─────────────────────────────────────────────────────
# The catalog stores the token as `{{env:GITHUB_PAT}}`; each writer renders it in its
# client's syntax. A wrong first write is permanent ("present → keep"), so the real
# catalog is driven through configureMcp for all eight agents, then through a full
# update for the grants. No network, no server start.

for GH_AGENT in claude cursor qwen opencode codex antigravity kimi universal; do
  GH_DIR="$TMPDIR/test-github-mcp-$GH_AGENT"
  mkdir -p "$GH_DIR"
  (cd "$ROOT_DIR" && node --input-type=module -e "
    const target = process.argv[1];
    const { discoverMcpServers } = await import('./dist/core/mcp.js');
    const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
    const servers = await discoverMcpServers('unity');
    await configureMcp(target, servers, ['context7', 'github'], process.argv[2]);
  " "$GH_DIR" "$GH_AGENT" > /dev/null 2>&1)
done

GH_CLAUDE="$TMPDIR/test-github-mcp-claude/.mcp.json"
GH_CURSOR="$TMPDIR/test-github-mcp-cursor/.cursor/mcp.json"
GH_QWEN="$TMPDIR/test-github-mcp-qwen/.qwen/settings.json"
GH_OPENCODE="$TMPDIR/test-github-mcp-opencode/opencode.json"
GH_CODEX="$TMPDIR/test-github-mcp-codex/.codex/config.toml"
GH_ANTIGRAVITY="$TMPDIR/test-github-mcp-antigravity/.agents/mcp_config.json"
GH_KIMI="$TMPDIR/test-github-mcp-kimi/.kimi-code/mcp.json"
GH_UNIVERSAL="$TMPDIR/test-github-mcp-universal/.mcp.json"
for GH_FILE in "$GH_CLAUDE" "$GH_CURSOR" "$GH_QWEN" "$GH_OPENCODE" "$GH_CODEX" "$GH_ANTIGRAVITY" "$GH_KIMI" "$GH_UNIVERSAL"; do
  assert_exists "$GH_FILE" "GitHub MCP written into ${GH_FILE#$TMPDIR/}"
  assert_not_contains "$GH_FILE" '\{\{env:' "no raw {{env:}} token left in ${GH_FILE#$TMPDIR/}"
done
assert_contains "$GH_CLAUDE" 'Bearer \$\{GITHUB_PAT\}' "claude: \${GITHUB_PAT}"
assert_contains "$GH_UNIVERSAL" 'Bearer \$\{GITHUB_PAT\}' "universal: \${GITHUB_PAT}, the same spelling as Claude Code"
assert_contains "$GH_CURSOR" 'Bearer \$\{env:GITHUB_PAT\}' "cursor: \${env:GITHUB_PAT}"
assert_contains "$GH_QWEN" '"httpUrl"' "qwen: an HTTP server goes into httpUrl"
assert_contains "$GH_QWEN" '\$\{GITHUB_PAT\}' "qwen: \${GITHUB_PAT}"
assert_contains "$GH_OPENCODE" '\{env:GITHUB_PAT\}' "opencode: {env:GITHUB_PAT}"
assert_contains "$GH_OPENCODE" '"oauth": false' "opencode: oauth off when the token is ours"
assert_contains "$GH_CODEX" 'bearer_token_env_var = "GITHUB_PAT"' "codex: bearer_token_env_var"
assert_contains "$GH_ANTIGRAVITY" 'Bearer YOUR_GITHUB_PAT' "antigravity: the YOUR_GITHUB_PAT placeholder"
assert_contains "$GH_KIMI" '"bearerTokenEnvVar": "GITHUB_PAT"' "kimi: the variable NAME goes into bearerTokenEnvVar"
assert_not_contains "$GH_KIMI" '"type"' "kimi: no type field (the transport is read off command/url)"
# Text search for `Authorization` is no good here: Context7's _comment, written into the same
# file, names it. The absence of the header is asserted on the entry's structure.
GH_KIMI_SHAPE=$(node -e "const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8')); const e = j.mcpServers.github; process.stdout.write(e && e.headers === undefined && e.bearerTokenEnvVar === 'GITHUB_PAT' ? 'ok' : 'bad');" "$GH_KIMI")
[[ "$GH_KIMI_SHAPE" == "ok" ]] || { echo "Assertion failed: kimi github entry must carry bearerTokenEnvVar and no headers"; exit 1; }

# Universal next to Claude Code shares ONE .mcp.json and ONE writer: the second agent finds the
# entries under its own codes and leaves the file byte-identical ("present → keep").
GH_SHARED_DIR="$TMPDIR/test-github-mcp-shared"
mkdir -p "$GH_SHARED_DIR"
for GH_SHARED_AGENT in claude universal; do
  (cd "$ROOT_DIR" && node --input-type=module -e "
    const target = process.argv[1];
    const { discoverMcpServers } = await import('./dist/core/mcp.js');
    const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
    const servers = await discoverMcpServers('unity');
    await configureMcp(target, servers, ['context7', 'github'], process.argv[2]);
  " "$GH_SHARED_DIR" "$GH_SHARED_AGENT" > /dev/null 2>&1)
  if [[ "$GH_SHARED_AGENT" == "claude" ]]; then
    assert_exists "$GH_SHARED_DIR/.mcp.json" "claude wrote the shared .mcp.json first"
    GH_SHARED_SHA="$(sha_of "$GH_SHARED_DIR/.mcp.json")"
  fi
done
assert_same_sha "$GH_SHARED_DIR/.mcp.json" "$GH_SHARED_SHA" \
  "universal after claude must leave the shared .mcp.json byte-identical (one file, one writer)"

# The wizard reads the real catalog: GitHub stays unchecked on a fresh install.
GH_PRESELECT=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const servers = await discoverMcpServers('unity');
  process.stdout.write(String(servers.get('github')?.preselect));
" 2>/dev/null)
if [[ "$GH_PRESELECT" != "false" ]]; then
  echo "Assertion failed: the catalog's github entry should parse with preselect === false, got: $GH_PRESELECT"
  exit 1
fi

# A hand-written github entry with a literal token is kept ("present → keep") and named —
# without its value ever reaching the output.
GH_OLD_DIR="$TMPDIR/test-github-mcp-old-entry"
mkdir -p "$GH_OLD_DIR"
cat > "$GH_OLD_DIR/.mcp.json" << 'EOF'
{
  "mcpServers": {
    "github": { "type": "http", "url": "https://example.test/", "headers": { "Authorization": "Bearer ghp_TEST" } }
  }
}
EOF
GH_OLD_ERR="$TMPDIR/test-github-mcp-old-entry.err"
(cd "$ROOT_DIR" && node --input-type=module -e "
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
  const servers = await discoverMcpServers('unity');
  await configureMcp(process.argv[1], servers, ['github'], 'claude');
" "$GH_OLD_DIR" > /dev/null 2> "$GH_OLD_ERR")
assert_contains "$GH_OLD_DIR/.mcp.json" 'ghp_TEST' "a hand-written github entry is kept as is"
assert_contains "$GH_OLD_ERR" 'does not match the catalog' "a kept github entry that does not match the catalog is named"
assert_not_contains "$GH_OLD_ERR" 'ghp_TEST' "the warning never prints the token"

# Grants: only unikit-pr gets mcp__github__*. unikit-pr and unikit-commit are in
# installedSkills — run_update has no --install-new, and without them the checks below
# would have no object.
GH_GRANTS_DIR="$TMPDIR/test-github-grants"
mkdir -p "$GH_GRANTS_DIR"
cat > "$GH_GRANTS_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "context7": "context7", "github": "github" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-pr", "unikit-commit"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$GH_GRANTS_DIR"
run_update "$GH_GRANTS_DIR"
assert_exists "$GH_GRANTS_DIR/.claude/skills/unikit-pr/SKILL.md" "unikit-pr installed in the grants project"
assert_exists "$GH_GRANTS_DIR/.claude/skills/unikit-commit/SKILL.md" "unikit-commit installed in the grants project"
assert_contains "$GH_GRANTS_DIR/.claude/skills/unikit-pr/SKILL.md" 'mcp__github__create_pull_request' \
  "unikit-pr carries the GitHub pull-request grants"
assert_not_contains "$GH_GRANTS_DIR/.claude/skills/unikit-commit/SKILL.md" 'mcp__github__' \
  "no other skill gets a GitHub grant"

echo "  ✓ GitHub MCP: eight clients get their own env reference syntax, unchecked by default, only unikit-pr granted"

# ─────────────────────────────────────────────────────
# Test 14f: Playwright MCP selected — eight clients get the npx command (cmd /c on win32),
# unchecked by default, and only the executors get the grants
# ─────────────────────────────────────────────────────
# The real catalog through configureMcp for all eight agents, then a full update for the
# grants, then the server deselected again. The command the writers get depends on the OS
# the suite runs on (configByPlatform.win32); PWM-1 in scripts/test-bridges.mjs covers the
# other OSes through resolvePlatformConfig. No network, no server start.

for PW_AGENT in claude cursor qwen opencode codex antigravity kimi universal; do
  PW_DIR="$TMPDIR/test-playwright-mcp-$PW_AGENT"
  mkdir -p "$PW_DIR"
  (cd "$ROOT_DIR" && node --input-type=module -e "
    const target = process.argv[1];
    const { discoverMcpServers } = await import('./dist/core/mcp.js');
    const { configureMcp } = await import('./dist/core/mcp-reconcile.js');
    const servers = await discoverMcpServers('unity');
    await configureMcp(target, servers, ['playwright'], process.argv[2]);
  " "$PW_DIR" "$PW_AGENT" > /dev/null 2>&1)
done

PW_CLAUDE="$TMPDIR/test-playwright-mcp-claude/.mcp.json"
PW_CURSOR="$TMPDIR/test-playwright-mcp-cursor/.cursor/mcp.json"
PW_QWEN="$TMPDIR/test-playwright-mcp-qwen/.qwen/settings.json"
PW_OPENCODE="$TMPDIR/test-playwright-mcp-opencode/opencode.json"
PW_CODEX="$TMPDIR/test-playwright-mcp-codex/.codex/config.toml"
PW_ANTIGRAVITY="$TMPDIR/test-playwright-mcp-antigravity/.agents/mcp_config.json"
PW_KIMI="$TMPDIR/test-playwright-mcp-kimi/.kimi-code/mcp.json"
PW_UNIVERSAL="$TMPDIR/test-playwright-mcp-universal/.mcp.json"
for PW_FILE in "$PW_CLAUDE" "$PW_CURSOR" "$PW_QWEN" "$PW_OPENCODE" "$PW_CODEX" "$PW_ANTIGRAVITY" "$PW_KIMI" "$PW_UNIVERSAL"; do
  assert_exists "$PW_FILE" "Playwright MCP written into ${PW_FILE#$TMPDIR/}"
  assert_contains "$PW_FILE" '@playwright/mcp@latest' "the Playwright package in ${PW_FILE#$TMPDIR/}"
  # Quoted on purpose: a pattern that starts with `--` would be read by grep as an option.
  assert_contains "$PW_FILE" '"--isolated"' "the --isolated flag in ${PW_FILE#$TMPDIR/}"
  assert_not_contains "$PW_FILE" '\{\{' "no template token left in ${PW_FILE#$TMPDIR/}"
done
assert_contains "$PW_CODEX" '\[mcp_servers\.playwright\]' "codex: the server under its own table"
# The command follows the OS the suite runs on; the expectation is computed in the same node call.
for PW_JSON in "$PW_CLAUDE" "$PW_UNIVERSAL"; do
  PW_SHAPE=$(node -e "
    const j = JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'));
    const e = j.mcpServers && j.mcpServers.playwright;
    const win = process.platform === 'win32';
    const ok = e && e.command === (win ? 'cmd' : 'npx')
      && JSON.stringify(e.args.slice(0, win ? 2 : 0)) === JSON.stringify(win ? ['/c', 'npx'] : []);
    process.stdout.write(ok ? 'ok' : 'bad:' + JSON.stringify(e));
  " "$PW_JSON")
  [[ "$PW_SHAPE" == "ok" ]] || { echo "Assertion failed: ${PW_JSON#$TMPDIR/} must start Playwright through npx (cmd /c npx on win32), got: $PW_SHAPE"; exit 1; }
done

# The wizard reads the real catalog: Playwright stays unchecked on a fresh install.
PW_PRESELECT=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const servers = await discoverMcpServers('unity');
  process.stdout.write(String(servers.get('playwright')?.preselect));
" 2>/dev/null)
if [[ "$PW_PRESELECT" != "false" ]]; then
  echo "Assertion failed: the catalog's playwright entry should parse with preselect === false, got: $PW_PRESELECT"
  exit 1
fi

# Grants: the executors get mcp__playwright__*, the planner and the review sidecar do not.
# Every file below is in installedSkills / installedSubagents — run_update has no
# --install-new, and without them the checks would have no object.
PW_GRANTS_DIR="$TMPDIR/test-playwright-grants"
mkdir -p "$PW_GRANTS_DIR"
cat > "$PW_GRANTS_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "engineBridges": {"selected": {}},
  "mcp": { "servers": { "playwright": "playwright" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-verify", "unikit-plan"],
      "installedSubagents": ["unikit-implement-worker", "unikit-review-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$PW_GRANTS_DIR"
run_update "$PW_GRANTS_DIR"
PW_VERIFY="$PW_GRANTS_DIR/.claude/skills/unikit-verify/SKILL.md"
PW_PLAN="$PW_GRANTS_DIR/.claude/skills/unikit-plan/SKILL.md"
PW_WORKER="$PW_GRANTS_DIR/.claude/agents/unikit-implement-worker.md"
PW_SIDECAR="$PW_GRANTS_DIR/.claude/agents/unikit-review-sidecar.md"
for PW_INSTALLED in "$PW_VERIFY" "$PW_PLAN" "$PW_WORKER" "$PW_SIDECAR"; do
  assert_exists "$PW_INSTALLED" "${PW_INSTALLED#$PW_GRANTS_DIR/} installed in the Playwright grants project"
done
assert_contains "$PW_VERIFY" 'mcp__playwright__' "unikit-verify carries the Playwright grant"
assert_contains "$PW_WORKER" 'mcp__playwright__' "the implement worker carries the Playwright grant"
assert_not_contains "$PW_PLAN" 'mcp__playwright__' "the planner gets no Playwright grant"
assert_not_contains "$PW_SIDECAR" 'mcp__playwright__' "the review sidecar gets no Playwright grant"

# Deselected again: the selection hash moves, the files are reinstalled and the grant is gone.
node -e "
  const fs = require('fs');
  const config = JSON.parse(fs.readFileSync(process.argv[1], 'utf8'));
  config.mcp.servers = {};
  fs.writeFileSync(process.argv[1], JSON.stringify(config, null, 2));
" "$PW_GRANTS_DIR/.unikit.json"
run_update "$PW_GRANTS_DIR"
assert_not_contains "$PW_VERIFY" 'mcp__playwright__' "unikit-verify loses the Playwright grant once the server is deselected"
assert_not_contains "$PW_WORKER" 'mcp__playwright__' "the implement worker loses the Playwright grant once the server is deselected"

echo "  ✓ Playwright MCP: eight clients, npx (cmd /c on win32), unchecked by default, executors granted"

# ─────────────────────────────────────────────────────
# Test 14e: Unity CLI is the only default; detection independently checks PATH and the engine floor
# ─────────────────────────────────────────────────────
# The wizard asks `detectBridge` for every bridge to label it, without changing the default selection.
# Driven here through the real catalog and the real functions of the
# build, on a fake PATH that holds an empty file called like the binary: nothing is executed, which is
# exactly what the installer promises (REQ-5).

E14_BIN="$TMPDIR/test-detect-bin"
mkdir -p "$E14_BIN" "$TMPDIR/test-detect-empty"
: > "$E14_BIN/unity"
: > "$E14_BIN/unity.exe"

e14_selected_by_default() {
  # $1 = project dir, $2 = folder on PATH, $3 = engine version line ("" = no version file)
  local project="$1" on_path="$2" version_line="$3"
  mkdir -p "$project"
  if [[ -n "$version_line" ]]; then
    mkdir -p "$project/ProjectSettings"
    printf '%s\nm_EditorVersionWithRevision: 0 (0)\n' "$version_line" > "$project/ProjectSettings/ProjectVersion.txt"
  fi
  (cd "$ROOT_DIR" && node --input-type=module -e "
    const { discoverMcpServers } = await import('./dist/core/mcp.js');
    const { detectBridge } = await import('./dist/core/bridges/detect.js');
    const { defaultBridgeIds } = await import('./dist/cli/wizard/prompts.js');
    const [project, onPath] = process.argv.slice(1);
    const servers = await discoverMcpServers('unity');
    const ctx = { projectDir: project, env: { PATH: onPath, Path: onPath, PATHEXT: '.EXE' }, platform: process.platform };
    const detected = new Set();
    const choices = [];
    for (const [fileId, entry] of servers) {
      if (!entry.isEngine) continue;
      choices.push({ fileId, fullName: entry.fullName, shortName: entry.fullName, isEngine: true, kind: entry.kind, order: entry.order });
      if (await detectBridge(entry, ctx)) detected.add(fileId);
    }
    process.stdout.write(JSON.stringify({ selected: [...defaultBridgeIds(choices)], detected: [...detected] }));
  " "$project" "$on_path" 2>/dev/null)
}

E14_FOUND=$(e14_selected_by_default "$TMPDIR/test-detect-old" "$E14_BIN" "m_EditorVersion: 2022.3.45f1")
[[ "$E14_FOUND" == '{"selected":["unity-cli"],"detected":[]}' ]] || { echo "Assertion failed: old Unity keeps CLI selected without a detection label, got: $E14_FOUND"; exit 1; }
E14_NEW=$(e14_selected_by_default "$TMPDIR/test-detect-new" "$E14_BIN" "m_EditorVersion: 6000.3.22f1")
[[ "$E14_NEW" == '{"selected":["unity-cli"],"detected":["unity-cli"]}' ]] || { echo "Assertion failed: supported Unity with the binary selects and detects only CLI, got: $E14_NEW"; exit 1; }
E14_FLOOR=$(e14_selected_by_default "$TMPDIR/test-detect-floor" "$E14_BIN" "m_EditorVersion: 6000.0.77f1")
[[ "$E14_FLOOR" == '{"selected":["unity-cli"],"detected":["unity-cli"]}' ]] || { echo "Assertion failed: Unity at the floor selects and detects only CLI, got: $E14_FLOOR"; exit 1; }
E14_NOBIN=$(e14_selected_by_default "$TMPDIR/test-detect-nobin" "$TMPDIR/test-detect-empty" "m_EditorVersion: 6000.3.22f1")
[[ "$E14_NOBIN" == '{"selected":["unity-cli"],"detected":[]}' ]] || { echo "Assertion failed: missing binary keeps CLI selected without a detection label, got: $E14_NOBIN"; exit 1; }
E14_NOFILE=$(e14_selected_by_default "$TMPDIR/test-detect-nofile" "$E14_BIN" "")
[[ "$E14_NOFILE" == '{"selected":["unity-cli"],"detected":[]}' ]] || { echo "Assertion failed: missing version file keeps CLI selected without a detection label, got: $E14_NOFILE"; exit 1; }
echo "  ✓ wizard detection: only CLI pre-selected in every case; detection requires the binary and a project at or above the floor"

# The summary of `init` prints the preparation lines of a selected bridge and the order line for two.
E14_SUMMARY=$(cd "$ROOT_DIR" && node --input-type=module -e "
  const { discoverMcpServers } = await import('./dist/core/mcp.js');
  const { getBridgeSetupLines } = await import('./dist/core/bridges/summary.js');
  const servers = await discoverMcpServers('unity');
  process.stdout.write(getBridgeSetupLines(servers, ['unity-biome-mcp', 'unity-cli'], process.argv[1]).join('\n'));
" "$TMPDIR/test-detect-new" 2>/dev/null)
E14_SUMMARY_FILE="$TMPDIR/test-detect-summary.txt"
printf '%s\n' "$E14_SUMMARY" > "$E14_SUMMARY_FILE"
assert_contains "$E14_SUMMARY_FILE" 'requires: CLI >= 1\.4\.0; package >= 1\.2\.0; engine >= 6000\.0' "init summary: the floors of the CLI"
assert_contains "$E14_SUMMARY_FILE" '\[asks first\] unity pipeline install --project-path "' "init summary: installing the package is asked for first, not done"
assert_contains "$E14_SUMMARY_FILE" '\[asks first\] unity pipeline install --project-path ".*" --no-skill' "init summary: the package is installed without the CLI's own agent skill"
assert_contains "$E14_SUMMARY_FILE" '^Order: unity-cli > unity-biome-mcp \(package default\)' "init summary: one line with the package order for two bridges"
echo "  ✓ init summary: floors, who performs each step, and the order line"

# ─────────────────────────────────────────────────────
# Test 15: two bridges at once, then one — BRIDGES.md, per-bridge trees, the sweep
# ─────────────────────────────────────────────────────
# The selection is a SET now. Two bridges deliver two trees under their own ids and one
# BRIDGES.md naming both in the package's default order; dropping one removes its tree and
# its block, leaves the other untouched, and a planted file in the sweep area disappears.
# Changing the selection never touches the user's order (it is not in any installed file).

TWO_BRIDGES_DIR="$TMPDIR/test-two-bridges"
mkdir -p "$TWO_BRIDGES_DIR"
cat > "$TWO_BRIDGES_DIR/.unikit.json" << 'EOF'
{
  "version": "1.0.0",
  "engine": "unity",
  "mcp": { "servers": {} },
  "engineBridges": { "selected": { "unity-biome-mcp": "unity-biome-mcp", "coplay-unity-mcp": "UnityMCP" } },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-implement", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$TWO_BRIDGES_DIR"
seed_rule "$TWO_BRIDGES_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$TWO_BRIDGES_DIR"

TWO_BRIDGES_BASE="$TWO_BRIDGES_DIR/.unikit/system/engine-bridges"
assert_exists "$TWO_BRIDGES_BASE/unity-biome-mcp/INDEX.md" "two bridges: the first bridge's tree is delivered"
assert_exists "$TWO_BRIDGES_BASE/coplay-unity-mcp/INDEX.md" "two bridges: the second bridge's tree is delivered"
assert_contains "$TWO_BRIDGES_BASE/unity-biome-mcp/INDEX.md" '^\| bridge \| unity-biome-mcp \|$' "two bridges: each tree carries its own bridge id (first)"
assert_contains "$TWO_BRIDGES_BASE/coplay-unity-mcp/INDEX.md" '^\| bridge \| coplay-unity-mcp \|$' "two bridges: each tree carries its own bridge id (second)"
assert_contains "$TWO_BRIDGES_BASE/BRIDGES.md" '^\| 1 \| unity-biome-mcp \| mcp \|$' "two bridges: BRIDGES.md gives the package's default order (first)"
assert_contains "$TWO_BRIDGES_BASE/BRIDGES.md" '^\| 2 \| coplay-unity-mcp \| mcp \|$' "two bridges: ...and the second"
assert_contains "$TWO_BRIDGES_BASE/BRIDGES.md" '^## coplay-unity-mcp$' "two bridges: BRIDGES.md has a block for the second bridge"
assert_contains "$TWO_BRIDGES_DIR/.claude/skills/unikit-implement/SKILL.md" 'mcp__unity-biome-mcp__' "two bridges: the grants of the first are injected"
assert_contains "$TWO_BRIDGES_DIR/.claude/skills/unikit-implement/SKILL.md" 'mcp__UnityMCP__' "two bridges: the grants of the second are injected"
assert_system_tree "$TWO_BRIDGES_DIR" yes "system tree matches the variable registry (two bridges)"

# Drop the first bridge and plant a stray file where the sweep must reach it.
mkdir -p "$TWO_BRIDGES_BASE/unity-biome-mcp/nested"
echo "ORPHAN" > "$TWO_BRIDGES_BASE/unity-biome-mcp/nested/orphan.txt"
echo "ORPHAN" > "$TWO_BRIDGES_BASE/stray.md"
TWO_BRIDGES_COPLAY_SHA=$(sha_of "$TWO_BRIDGES_BASE/coplay-unity-mcp/INDEX.md")
CONFIG="$TWO_BRIDGES_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: { 'coplay-unity-mcp': 'UnityMCP' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
run_update "$TWO_BRIDGES_DIR"

assert_not_exists "$TWO_BRIDGES_BASE/unity-biome-mcp" "one bridge dropped: its whole tree is gone, nested orphan included"
assert_not_exists "$TWO_BRIDGES_BASE/stray.md" "one bridge dropped: a stray file in the layer is swept"
assert_file_unchanged "$TWO_BRIDGES_BASE/coplay-unity-mcp/INDEX.md" "$TWO_BRIDGES_COPLAY_SHA" "one bridge dropped: the tree that stays is byte-identical"
assert_contains "$TWO_BRIDGES_BASE/BRIDGES.md" '^\| 1 \| coplay-unity-mcp \| mcp \|$' "one bridge dropped: BRIDGES.md follows the selection"
assert_not_contains "$TWO_BRIDGES_BASE/BRIDGES.md" 'unity-biome-mcp' "one bridge dropped: its block is gone from BRIDGES.md"
assert_not_contains "$TWO_BRIDGES_DIR/.claude/skills/unikit-implement/SKILL.md" 'mcp__unity-biome-mcp__' "one bridge dropped: its grants are removed (the hash took the set)"
assert_system_tree "$TWO_BRIDGES_DIR" yes "system tree matches the variable registry (one bridge left)"
echo "  ✓ engine-bridges: two bridges deliver two trees and one BRIDGES.md; dropping one sweeps exactly its own"

# ─────────────────────────────────────────────────────
# Test 15b: a command-line bridge beside an MCP bridge — its block in BRIDGES.md, nothing in the settings
# file, the section of what was not selected, and the order that is not part of any installed byte
# ─────────────────────────────────────────────────────
# The Unity CLI registers nothing in .mcp.json; it ships a small rules tree of measured exceptions. What the skills need from it
# (how to call it, how to list its catalog, how to probe its version and the package, the floors) is
# printed into its block of BRIDGES.md from the card.

CLI_BRIDGE_DIR="$TMPDIR/test-cli-bridge"
mkdir -p "$CLI_BRIDGE_DIR"
cat > "$CLI_BRIDGE_DIR/.unikit.json" << 'EOF'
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
      "installedSkills": ["unikit-implement", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$CLI_BRIDGE_DIR"
seed_rule "$CLI_BRIDGE_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$CLI_BRIDGE_DIR"

CLI_BRIDGE_BASE="$CLI_BRIDGE_DIR/.unikit/system/engine-bridges"
CLI_BRIDGE_MANIFEST="$CLI_BRIDGE_BASE/BRIDGES.md"
assert_exists "$CLI_BRIDGE_MANIFEST" "cli bridge: BRIDGES.md is delivered"
CLI_BLOCK_AT=$(grep -n '^## unity-cli$' "$CLI_BRIDGE_MANIFEST" | head -1 | cut -d: -f1)
BIOME_BLOCK_AT=$(grep -n '^## unity-biome-mcp$' "$CLI_BRIDGE_MANIFEST" | head -1 | cut -d: -f1)
if [[ -z "$CLI_BLOCK_AT" || -z "$BIOME_BLOCK_AT" || "$CLI_BLOCK_AT" -ge "$BIOME_BLOCK_AT" ]]; then
  echo "Assertion failed: the block of unity-cli must come before the block of unity-biome-mcp (got $CLI_BLOCK_AT / $BIOME_BLOCK_AT)"
  exit 1
fi
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| 1 \| unity-cli \| cli \|$' "cli bridge: the default order puts the CLI first"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| 2 \| unity-biome-mcp \| mcp \|$' "cli bridge: ...and Biome second"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| call \| `unity command --project-path ' "cli bridge: the call form carries the project path"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| probe version \| `unity --version` \|$' "cli bridge: the version probe"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| probe package \| read `Packages/packages-lock.json`' "cli bridge: the package is probed by reading a file, not by a command"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| ready \| `unity wait ready --project-path ' "cli bridge: the ready form waits with unity wait ready and carries the project path"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| catalog list \| `unity command --detail compact --project-path ' "cli bridge: the whole-catalog form carries the project path"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| catalog tags \| `unity command --project-path ' "cli bridge: the tags form carries the project path"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| catalog tag \| `unity command --project-path .* --tag <tag>` \|$' "cli bridge: the tag form takes the tag last"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| probe version \| read the entry `unity-biome-mcp` in the MCP settings files of this project' "cli bridge: the MCP bridge reads its version from the settings files"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| floor \| CLI >= 1\.4\.0; package >= 1\.2\.0; engine >= 6000\.0 \|$' "cli bridge: the floors of the card"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| unity-biome-cli \| .* \| `ubiome version` \|$' "cli bridge: the Biome command line, not selected, is offered with its probe"
assert_not_contains "$CLI_BRIDGE_MANIFEST" '^\| unity-cli \| .* \| `unity --version` \|$' "cli bridge: ...and the selected Unity CLI is not"

# The CLI registers nothing: the settings file names Biome and not the CLI.
CLI_BRIDGE_KEYS=$(node -e "
  const fs = require('fs'); const f = process.argv[1];
  const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { mcpServers: {} };
  process.stdout.write(Object.keys(j.mcpServers || {}).sort().join(','));
" "$CLI_BRIDGE_DIR/.mcp.json")
if [[ "$CLI_BRIDGE_KEYS" != *"unity-biome-mcp"* || ",$CLI_BRIDGE_KEYS," == *",unity,"* ]]; then
  echo "Assertion failed: .mcp.json should hold the Biome entry and none for the CLI, got: $CLI_BRIDGE_KEYS"
  exit 1
fi
assert_exists "$CLI_BRIDGE_BASE/unity-biome-mcp/INDEX.md" "cli bridge: the tree of the MCP bridge is delivered"
assert_exists "$CLI_BRIDGE_BASE/unity-cli/INDEX.md" "cli bridge: the rules tree of the CLI is delivered"
assert_exists "$CLI_BRIDGE_BASE/unity-cli/verification.md" "cli bridge: ...with its gate calibration"
assert_contains "$CLI_BRIDGE_BASE/unity-cli/INDEX.md" '^\| bridge \| unity-cli \|$' "cli bridge: the tree carries the stamp of its bridge (INDEX)"
assert_contains "$CLI_BRIDGE_BASE/unity-cli/verification.md" '^\| bridge \| unity-cli \|$' "cli bridge: ...and the calibration"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| rules \| \.unikit/system/engine-bridges/unity-cli/INDEX\.md \|$' "cli bridge: BRIDGES.md points to the tree"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| verification \| \.unikit/system/engine-bridges/unity-cli/verification\.md \|$' "cli bridge: ...and to the calibration"
assert_system_tree "$CLI_BRIDGE_DIR" yes "system tree matches the variable registry (CLI and Biome)"

# init writes the order file in package order, with no skill in between. Order lives in .unikit/bridges.yaml and
# in no installed byte: editing it reinstalls nothing and leaves BRIDGES.md byte-identical. A change of the SET
# is the opposite: it reinstalls.
assert_exists "$CLI_BRIDGE_DIR/.unikit/bridges.yaml" "cli bridge: the order file is created"
assert_contains "$CLI_BRIDGE_DIR/.unikit/bridges.yaml" '^  - unity-cli$' "cli bridge: ...with the CLI in it (package order)"
CLI_BRIDGE_SKILL="$CLI_BRIDGE_DIR/.claude/skills/unikit-implement/SKILL.md"
CLI_BRIDGE_SKILL_SHA=$(sha_of "$CLI_BRIDGE_SKILL")
CLI_BRIDGE_MANIFEST_SHA=$(sha_of "$CLI_BRIDGE_MANIFEST")
printf 'order:\n  - unity-biome-mcp\n  - unity-cli\n' > "$CLI_BRIDGE_DIR/.unikit/bridges.yaml"
run_update "$CLI_BRIDGE_DIR"
assert_same_sha "$CLI_BRIDGE_SKILL" "$CLI_BRIDGE_SKILL_SHA" "cli bridge: a user order reinstalls no skill"
assert_same_sha "$CLI_BRIDGE_MANIFEST" "$CLI_BRIDGE_MANIFEST_SHA" "cli bridge: ...and does not touch BRIDGES.md"
assert_contains "$CLI_BRIDGE_DIR/.unikit/bridges.yaml" '^  - unity-biome-mcp$' "cli bridge: a hand-edited order survives an update"

# Only Biome selected: the CLI moves to the section of what was not selected, with its probe, and
# the skill (whose source hash took the set) loses the CLI's grants.
CONFIG="$CLI_BRIDGE_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.engineBridges = { selected: { 'unity-biome-mcp': 'unity-biome-mcp' } };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
run_update "$CLI_BRIDGE_DIR"
assert_contains "$CLI_BRIDGE_MANIFEST" '^## Not selected$' "cli bridge: a bridge that can be probed but was not selected gets its section"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| unity-cli \| .* \| `unity --version` \|$' "cli bridge: ...with the probe that tells whether it is installed here"
assert_not_contains "$CLI_BRIDGE_MANIFEST" '^## unity-cli$' "cli bridge: ...and no block of its own"
assert_contains "$CLI_BRIDGE_MANIFEST" '^\| 1 \| unity-biome-mcp \| mcp \|$' "cli bridge: the default order follows the selection"
assert_not_contains "$CLI_BRIDGE_DIR/.unikit/bridges.yaml" 'unity-cli' "cli bridge: a dropped bridge leaves the hand-edited order file"
assert_contains "$CLI_BRIDGE_DIR/.unikit/bridges.yaml" '^  - unity-biome-mcp$' "cli bridge: ...and the one that stays is kept"
if [[ "$(sha_of "$CLI_BRIDGE_SKILL")" == "$CLI_BRIDGE_SKILL_SHA" ]]; then
  echo "Assertion failed: changing the set of bridges should reinstall the executor skill (its grants changed)"
  exit 1
fi
echo "  ✓ engine-bridges: a CLI bridge is described in BRIDGES.md and registers nothing; order is no installed byte; the unselected CLI is offered with its probe"

# ─────────────────────────────────────────────────────
# Test 15c: both Biome bridges beside the Unity CLI — the command line of Biome gets its block, its tree and the
# second place of the package order, and registers nothing
# ─────────────────────────────────────────────────────
# The command line of Biome reaches the plugin over TCP, addressed by --port <port> from the port file of the
# project; its card goes second in the package order (Unity CLI 1, Biome CLI 2, Biome MCP 3, Coplay 4), and a
# first run writes that order into .unikit/bridges.yaml. Like the Unity CLI it has no entry in any settings file.

BIOME_CLI_DIR="$TMPDIR/test-biome-cli-bridge"
mkdir -p "$BIOME_CLI_DIR"
cat > "$BIOME_CLI_DIR/.unikit.json" << 'EOF'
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
      "installedSkills": ["unikit-implement", "unikit-verify"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$BIOME_CLI_DIR"
seed_rule "$BIOME_CLI_DIR" unity core "$CORE_RULE_UNITY_CODE_STYLE"
run_update "$BIOME_CLI_DIR"

BIOME_CLI_BASE="$BIOME_CLI_DIR/.unikit/system/engine-bridges"
BIOME_CLI_MANIFEST="$BIOME_CLI_BASE/BRIDGES.md"
assert_exists "$BIOME_CLI_MANIFEST" "biome cli bridge: BRIDGES.md is delivered"
assert_contains "$BIOME_CLI_MANIFEST" '^\| 1 \| unity-cli \| cli \|$' "biome cli bridge: the default order puts the Unity CLI first"
assert_contains "$BIOME_CLI_MANIFEST" '^\| 2 \| unity-biome-cli \| cli \|$' "biome cli bridge: ...the Biome command line second"
assert_contains "$BIOME_CLI_MANIFEST" '^\| 3 \| unity-biome-mcp \| mcp \|$' "biome cli bridge: ...and the Biome MCP server third"
UCLI_BLOCK_AT=$(grep -n '^## unity-cli$' "$BIOME_CLI_MANIFEST" | head -1 | cut -d: -f1)
BCLI_BLOCK_AT=$(grep -n '^## unity-biome-cli$' "$BIOME_CLI_MANIFEST" | head -1 | cut -d: -f1)
BMCP_BLOCK_AT=$(grep -n '^## unity-biome-mcp$' "$BIOME_CLI_MANIFEST" | head -1 | cut -d: -f1)
if [[ -z "$UCLI_BLOCK_AT" || -z "$BCLI_BLOCK_AT" || -z "$BMCP_BLOCK_AT" || "$UCLI_BLOCK_AT" -ge "$BCLI_BLOCK_AT" || "$BCLI_BLOCK_AT" -ge "$BMCP_BLOCK_AT" ]]; then
  echo "Assertion failed: the blocks must go unity-cli, unity-biome-cli, unity-biome-mcp (got $UCLI_BLOCK_AT / $BCLI_BLOCK_AT / $BMCP_BLOCK_AT)"
  exit 1
fi
assert_contains "$BIOME_CLI_MANIFEST" '^\| call \| `ubiome call <command> \[<key>=<value> \.\.\.\] --port <port>` \|$' "biome cli bridge: the call form ends with the port slot"
assert_contains "$BIOME_CLI_MANIFEST" '^\| probe version \| `ubiome version` \|$' "biome cli bridge: the version probe"
assert_contains "$BIOME_CLI_MANIFEST" '^\| floor \| CLI >= 3\.0\.3; engine >= 6000\.0 \|$' "biome cli bridge: the floors of the card"
assert_contains "$BIOME_CLI_MANIFEST" '^\| status \| `ubiome call get_capabilities --port <port>` \|$' "biome cli bridge: the status form reads the capabilities"
assert_contains "$BIOME_CLI_MANIFEST" '^\| rules \| \.unikit/system/engine-bridges/unity-biome-cli/INDEX\.md \|$' "biome cli bridge: BRIDGES.md points to the tree"
assert_contains "$BIOME_CLI_MANIFEST" '^\| verification \| \.unikit/system/engine-bridges/unity-biome-cli/verification\.md \|$' "biome cli bridge: ...and to the calibration"
assert_contains "$BIOME_CLI_MANIFEST" '^\| guide \| \.unikit/memory/code/stack/unity-biome-cli\.md ' "biome cli bridge: the guide row names the stack rule of the bridge"
assert_not_contains "$BIOME_CLI_MANIFEST" '^## Not selected$' "biome cli bridge: every bridge with a probe is selected (Coplay has none), so no such section"
assert_exists "$BIOME_CLI_BASE/unity-biome-cli/INDEX.md" "biome cli bridge: the rules tree is delivered"
assert_exists "$BIOME_CLI_BASE/unity-biome-cli/verification.md" "biome cli bridge: ...with its gate calibration"
assert_contains "$BIOME_CLI_BASE/unity-biome-cli/INDEX.md" '^\| bridge \| unity-biome-cli \|$' "biome cli bridge: the tree carries the stamp of its bridge (INDEX)"
assert_contains "$BIOME_CLI_BASE/unity-biome-cli/verification.md" '^\| bridge \| unity-biome-cli \|$' "biome cli bridge: ...and the calibration"

# The command line registers nothing: the settings file names the Biome MCP server and not ubiome.
BIOME_CLI_KEYS=$(node -e "
  const fs = require('fs'); const f = process.argv[1];
  const j = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { mcpServers: {} };
  process.stdout.write(Object.keys(j.mcpServers || {}).sort().join(','));
" "$BIOME_CLI_DIR/.mcp.json")
if [[ "$BIOME_CLI_KEYS" != *"unity-biome-mcp"* || "$BIOME_CLI_KEYS" == *"ubiome"* ]]; then
  echo "Assertion failed: .mcp.json should hold the Biome MCP entry and none for ubiome, got: $BIOME_CLI_KEYS"
  exit 1
fi

# The first run writes the package order of the set into the order file.
BIOME_ORDER="$BIOME_CLI_DIR/.unikit/bridges.yaml"
assert_exists "$BIOME_ORDER" "biome cli bridge: the order file is created"
UCLI_ORDER_AT=$({ grep -n '^  - unity-cli$' "$BIOME_ORDER" || true; } | head -1 | cut -d: -f1)
BCLI_ORDER_AT=$({ grep -n '^  - unity-biome-cli$' "$BIOME_ORDER" || true; } | head -1 | cut -d: -f1)
BMCP_ORDER_AT=$({ grep -n '^  - unity-biome-mcp$' "$BIOME_ORDER" || true; } | head -1 | cut -d: -f1)
if [[ -z "$UCLI_ORDER_AT" || -z "$BCLI_ORDER_AT" || -z "$BMCP_ORDER_AT" || "$UCLI_ORDER_AT" -ge "$BCLI_ORDER_AT" || "$BCLI_ORDER_AT" -ge "$BMCP_ORDER_AT" ]]; then
  echo "Assertion failed: bridges.yaml should list unity-cli, unity-biome-cli, unity-biome-mcp in this order (got $UCLI_ORDER_AT / $BCLI_ORDER_AT / $BMCP_ORDER_AT)"
  cat "$BIOME_ORDER"
  exit 1
fi
assert_system_tree "$BIOME_CLI_DIR" yes "system tree matches the variable registry (both Biome bridges)"
echo "  ✓ engine-bridges: the Biome command line takes the second place of the package order, gets its block and its tree, and registers nothing"

# ─────────────────────────────────────────────────────
# Test 16: the references skill is delivered with its grants, and Context7 reaches the executors that
# read documentation
# ─────────────────────────────────────────────────────
# (a0) /unikit-bridge-route: its format reference and no grant beyond the question tool.
# (a) /unikit-references: the question tool and curl; a Codex project gets the slash calls rewritten
#     in the reference files too.
# (b) Context7 in worker, coordinator and verify, and removed again with the server.

DOCS_SKILLS_DIR="$TMPDIR/test-docs-skills"
mkdir -p "$DOCS_SKILLS_DIR"
cat > "$DOCS_SKILLS_DIR/.unikit.json" << 'EOF'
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
      "installedSkills": ["unikit-bridge-route", "unikit-references", "unikit-implement"],
      "installedSubagents": []
    },
    {
      "id": "codex",
      "skillsDir": ".codex/skills",
      "subagentsDir": ".codex/agents",
      "installedSkills": ["unikit-bridge-route", "unikit-references"],
      "installedSubagents": []
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$DOCS_SKILLS_DIR"
run_update "$DOCS_SKILLS_DIR"

# (a0) /unikit-bridge-route: its format reference, the question tool and no grant beyond it; a Codex project
# gets the slash call in the reference file rewritten.
ROUTE_SKILL="$DOCS_SKILLS_DIR/.claude/skills/unikit-bridge-route"
assert_exists "$ROUTE_SKILL/SKILL.md" "bridge route: the skill is delivered"
assert_exists "$ROUTE_SKILL/references/format.md" "bridge route: the routing file format is delivered"
assert_not_contains "$ROUTE_SKILL/SKILL.md" '\{\{(skills_dir|self_name)\}\}' "bridge route: the path variables are substituted"
assert_contains "$ROUTE_SKILL/SKILL.md" '\.claude/skills/unikit-bridge-route/references/format\.md' "bridge route: the reference is named by its installed path"
assert_contains "$ROUTE_SKILL/SKILL.md" 'AskUserQuestion' "bridge route: the question tool is granted"
assert_contains "$ROUTE_SKILL/SKILL.md" '^\*\*User questions\.\*\* Right before your first question' "bridge route: the user-questions pointer is carried"
# The one shell grant is the config read every skill carries (**Config reads.**, CFR-2).
ROUTE_EXTRA_GRANTS="$({ grep -E '^  - (Bash|PowerShell|Agent|Skill)' "$ROUTE_SKILL/SKILL.md" || true; } | { grep -vxF -e '  - Bash(unikit-ai config get *)' -e '  - PowerShell(unikit-ai config get *)' || true; })"
if [[ -n "$ROUTE_EXTRA_GRANTS" ]]; then
  echo "Assertion failed: bridge route must be granted no shell beyond the config read, no subagent and no skill"; exit 1
fi
CODEX_ROUTE_FORMAT="$DOCS_SKILLS_DIR/.codex/skills/unikit-bridge-route/references/format.md"
assert_exists "$CODEX_ROUTE_FORMAT" "bridge route (codex): the routing file format is delivered"
assert_contains "$CODEX_ROUTE_FORMAT" '\$unikit-bridge-route' "bridge route (codex): /unikit-bridge-route is written as \$unikit-bridge-route in the reference file"
assert_not_contains "$CODEX_ROUTE_FORMAT" '/unikit-bridge-route' "bridge route (codex): no slash call is left in the reference file"

REFS_SKILL="$DOCS_SKILLS_DIR/.claude/skills/unikit-references"
assert_exists "$REFS_SKILL/SKILL.md" "references: the skill is delivered"
assert_exists "$REFS_SKILL/references/index-format.md" "references: the index format is delivered"
assert_contains "$REFS_SKILL/SKILL.md" 'AskUserQuestion' "references: the question tool is granted"
grep -qF 'Bash(curl *)' "$REFS_SKILL/SKILL.md" || { echo "Assertion failed: references: curl is not granted"; exit 1; }
assert_not_contains "$REFS_SKILL/SKILL.md" 'unity' "references: the user-references skill names no engine tool"
assert_contains "$REFS_SKILL/SKILL.md" '^\*\*User questions\.\*\* Right before your first question' "references: the user-questions pointer is carried"

# A Codex project: the slash calls in the reference files are rewritten like the skill text is.
CODEX_REFS="$DOCS_SKILLS_DIR/.codex/skills/unikit-references/references/index-format.md"
assert_exists "$CODEX_REFS" "references (codex): the index format is delivered"
assert_contains "$CODEX_REFS" '\$unikit-references' "references (codex): /unikit-references is written as \$unikit-references in the reference file"
assert_not_contains "$CODEX_REFS" '/unikit-references' "references (codex): no slash call is left in the reference file"
echo "  ✓ bridge route and references: delivered with their reference files and no grant beyond the question tool (curl for references), Codex gets the slash call rewritten"

# (b) Context7 for the executors
C7_DIR="$TMPDIR/test-context7-executors"
mkdir -p "$C7_DIR"
cat > "$C7_DIR/.unikit.json" << 'EOF'
{
  "version": "3.0.0",
  "engine": "unity",
  "mcp": { "servers": { "context7": "context7" } },
  "engineBridges": { "selected": {} },
  "agents": [
    {
      "id": "claude",
      "skillsDir": ".claude/skills",
      "subagentsDir": ".claude/agents",
      "installedSkills": ["unikit-verify", "unikit-implement", "unikit-execute"],
      "installedSubagents": ["unikit-implement-worker", "unikit-implement-coordinator", "unikit-review-sidecar"]
    }
  ],
  "rules": {
    "installed": { "version": "1.0.0", "modules": { "code": { "core": [], "stack": [] } } }
  }
}
EOF
inject_fake_registry "$C7_DIR"
run_update "$C7_DIR"
C7_FILES=("$C7_DIR/.claude/agents/unikit-implement-worker.md" "$C7_DIR/.claude/agents/unikit-implement-coordinator.md" "$C7_DIR/.claude/skills/unikit-verify/SKILL.md" "$C7_DIR/.claude/skills/unikit-execute/SKILL.md")
for c7_file in "${C7_FILES[@]}"; do
  assert_exists "$c7_file" "context7: ${c7_file#$TMPDIR/} is installed"
  assert_contains "$c7_file" 'mcp__context7__resolve-library-id' "context7: ${c7_file##*/} may resolve a library"
  assert_contains "$c7_file" 'mcp__context7__query-docs' "context7: ${c7_file##*/} may query its documentation"
done
grep -qF 'Agent(unikit-implement-worker' "$C7_DIR/.claude/agents/unikit-implement-coordinator.md" || { echo "Assertion failed: the coordinator lost its Agent(...) entry"; exit 1; }
assert_contains "$C7_DIR/.claude/agents/unikit-implement-coordinator.md" 'AskUserQuestion' "context7: the coordinator keeps its question tool"
assert_exists "$C7_DIR/.claude/agents/unikit-review-sidecar.md" "context7: the review sidecar is installed (so its absence of grants means something)"
assert_not_contains "$C7_DIR/.claude/agents/unikit-review-sidecar.md" 'mcp__context7__' "context7: the review sidecar is not granted"

CONFIG="$C7_DIR/.unikit.json" node -e "
    const fs=require('fs'); const f=process.env.CONFIG;
    const c=JSON.parse(fs.readFileSync(f,'utf8'));
    c.mcp = { servers: {} };
    fs.writeFileSync(f, JSON.stringify(c,null,2));
"
run_update "$C7_DIR"
for c7_file in "${C7_FILES[@]}"; do
  assert_not_contains "$c7_file" 'mcp__context7__' "context7 deselected: ${c7_file##*/} loses the grants"
done
echo "  ✓ context7: granted to verify, execute, the worker and the coordinator, and taken back with the server"

# ─────────────────────────────────────────────────────
# Final sweep: agent-filter markers must not leak into any install
# ─────────────────────────────────────────────────────
# Every installed SKILL.md and subagent .md across every test scenario in
# this script (codex / claude / godot / backward-
# compat) must have its <!-- unikit:agents ... --> / <!-- unikit:end -->
# markers stripped — both when the guarded block is kept for the target
# agent and when it is cut for a non-listed agent. A single leaked marker
# here means installSkillWithTransformer (or one of the subagent install
# paths) reintroduced the raw source after copyDirectory.

LEAK_FILES=$(grep -rlE 'unikit:agents|unikit:end' "$TMPDIR" \
  --include='SKILL.md' --include='*.md' 2>/dev/null || true)

if [[ -n "$LEAK_FILES" ]]; then
  echo "Assertion failed: agent-filter markers leaked into installed files"
  echo "--- leaked files ---"
  while IFS= read -r leak; do
    echo "  $leak"
    grep -nE 'unikit:agents|unikit:end' "$leak" | head -3 | sed 's/^/    /'
  done <<< "$LEAK_FILES"
  echo "  ---"
  exit 1
fi

SWEPT_FILE_COUNT=$(find "$TMPDIR" \( -name 'SKILL.md' -o -path '*/agents/*.md' \) -type f 2>/dev/null | wc -l | tr -d ' ')
echo "  ✓ agent-filter no-leak sweep: 0 leaks across $SWEPT_FILE_COUNT installed files"

echo ""
node "$ROOT_DIR/scripts/test-provider-rule-flow.mjs"

# REQ-011: init / update never create the global settings folder (UNIKIT_GLOBAL_DIR, test-fixtures.sh).
if [[ -e "$UNIKIT_GLOBAL_DIR" ]]; then
  echo "Assertion failed: the global settings folder was created by the CLI: $UNIKIT_GLOBAL_DIR"
  exit 1
fi
echo "  ✓ global settings folder: not created by any run of this script"

echo "install smoke tests passed"
