[← Skills Reference](skills.md) · [Back to README](../README.md) · [Plan Files →](plan-files.md)

# Subagents

UniKit AI ships eight subagents alongside the skill set. They split long-running workflows into single-responsibility roles, so the main conversation stays focused while planning, implementation, and quality checks run in parallel or in background.

Bundled subagents install into `<agent-config>/agents/` during `unikit-ai init` (for agents that support subagents - Claude Code and, through an install-time adapter, Kimi Code, per `AGENT_REGISTRY.supportsSubagents`). Agents without subagent support still get the skill set; the workflows then fall back to inline execution.

## Overview

The subagent layer exists for six reasons:

- **Context hygiene** - keep noisy phase work (exploration, verification, review) out of the main conversation
- **Parallelism** - run independent plan phases side by side via a worker pool, instead of serializing everything
- **Plan refinement** - iterate plan → critique → polish in a tight loop until the plan is implementation-ready
- **Read-only audits** - run review, architecture, docs-drift, and commit checks in background without risk of accidental edits
- **Specialization** - each sidecar loads only the rules it needs (architecture boundaries, commit conventions, doc structure, etc.)
- **Separation of delegation** - pipeline skills (`/unikit-implement`, `/unikit-fix`, `/unikit-verify`) own code-writing inline after Bootstrap; coordinators and sidecars add orchestration and quality signals without replacing the skill's inline work

## Two Tiers + Delegation Aliases

```
+-------------------------------------------------------------+
|  Top-level coordinator (claude|kimi --agent ...)            |
|    - unikit-implement-coordinator                           |
|    - unikit-plan-coordinator                                |
+------+-----------------------------------------------+------+
       |                                               |
       v                                               v
+-------------------+                       +-----------------------+
|  Internal workers |                       |  Read-only sidecars   |
|  - implement-     |                       |  - review-sidecar     |
|    worker         |                       |  - architecture-      |
|  - plan-polisher  |                       |    sidecar            |
+-------------------+                       |  - commit-sidecar     |
                                            |  - docs-sidecar       |
                                            +-----------------------+

+-------------------------------------------------------------+
|  Delegation aliases (from inside skills)                    |
|   skill-loading, executors (call head + skill call)         |
|    - develop-agent   (parallel/deep-dive only after         |
|                       the Bootstrap refactor)               |
|    - docs-agent      (update or create documentation)       |
|   launched with a prompt (call head from the profile)       |
|    - recon-agent     (reader: read-only reconnaissance)     |
|    - recon-writer-agent (reader: ultra recon, own file)     |
|    - check-agent     (validator: fresh-context check)       |
|    - lens-agent      (validator: adversarial review lens)   |
+-------------------------------------------------------------+
```

| Tier | Members | Launch | Can spawn subagents? |
|------|---------|--------|----------------------|
| Coordinator | `unikit-implement-coordinator`, `unikit-plan-coordinator` | `claude --agent <name>` / `kimi --agent <name>` (top-level session) | Yes |
| Internal worker | `unikit-implement-worker`, `unikit-plan-polisher` | Spawned by coordinator | No |
| Sidecar (background, read-only) | `unikit-review-sidecar`, `unikit-architecture-sidecar`, `unikit-commit-sidecar`, `unikit-docs-sidecar` | Spawned by `unikit-implement-coordinator` | No |
| Delegation alias | `develop-agent`, `docs-agent` (skill-loading, executors) · `recon-agent`, `recon-writer-agent` (readers) · `check-agent`, `lens-agent` (validators) | `Agent(...)` from a skill; the expansion is declared in that skill's `## Delegation agents` | Depends on the skill loaded - aliases do not carry the top-level privilege |

## Top-Level Agent Sessions

Claude Code lets a subagent launch subagents only when its agent file lists the `Agent` tool: in the probe of 2026-10-18 a file agent with a bare `Agent` entry in `tools` launched two subagents itself (depth 2, see [Nested launches](#nested-launches-and-effort---what-is-established)), and an agent without that entry cannot. The list form `Agent(unikit-implement-worker, …)` that the coordinators use was not tried for a coordinator started as a subagent, so the coordinators still must start as a **top-level custom agent session**:

```bash
claude --agent unikit-implement-coordinator
claude --agent unikit-plan-coordinator

# Kimi Code
kimi --agent unikit-implement-coordinator
kimi --agent unikit-plan-coordinator
```

On Kimi Code the dispatch right comes from the agent file instead: only an agent whose `tools` carries `Agent` can dispatch, and the subagent types it may start are its `subagents` list, which the installer writes for the two coordinators - see [agents.md](agents.md#kimi-code).

If a coordinator detects that it is running as an ordinary subagent, it must stop immediately - that is how `unikit-plan-coordinator` and `unikit-implement-coordinator` are written.

`unikit-implement-coordinator` never hands a `Measure:` or a `Hand-back:` task of a balance plan to `unikit-implement-worker`: it carries them out itself in its own session after the worker has returned the phase's other tasks, and the worker returns such a task unexecuted if one reaches it.

Everything else (`unikit-implement-worker`, `unikit-plan-polisher`, sidecars, delegation aliases) is spawned automatically from the coordinator or a workflow skill. Users normally never launch those by hand.

## Coordinators

### `unikit-implement-coordinator`

Dependency-aware plan execution.

- Reads the plan manifest, builds the phase dependency graph, groups independent phases into layers
- With `Testing: yes` and two or more test-checkpoint tasks in its scope, asks once before the first layer whether to merge their test runs (the same question as `/unikit-implement`; no answer in a non-interactive run → runs as written)
- **Single ready phase** → executes tasks directly inside the coordinator (no worker overhead). Bootstraps principles + rules (`dev-principles.md`, `RULES.md`, the `ARCHITECTURE.md` root, `RULES_INDEX.md`, core rules) before the phase and loads the topic files of both roots (`.unikit/rules/`, `.unikit/architecture/`) that match the phase, then writes code inline. A worker loads the same topic files by its own phase
- **Multiple independent phases** → dispatches one `unikit-implement-worker` per phase (up to 3 in parallel per layer)
- Never hands a `Measure:` or a `Hand-back:` task of a balance plan to a worker - it carries them out itself, in its own session, after the worker has returned the phase's other tasks
- After each layer: launches background sidecars (review, architecture, commit, docs), merges material findings, hands commit checkpoints to the `unikit-commit` skill (it never writes a commit message itself), advances to the next layer
- Settles the model and the effort of every worker and sidecar it launches by the role of that agent (the table in `.unikit/system/subagent-roles.md`) and passes them as the `model` and `effort` call parameters; with no config key it passes nothing and the `model:` of the agent's own file applies. On Kimi Code it passes neither - see [Subagent arguments](#subagent-arguments)
- Annotates the manifest with layer markers and `[~]` / `[x]` / `[!]` status in real time
- Under `Testing: yes`, reports a final run closed by reuse apart from a performed one (`Test runs: <n> performed · <m> merged · <r> reused`)
- **Is itself a writer of `## Engine Bridge Findings`** in the single-phase branch, where no worker exists to do it - same rules as everywhere else (`F<n>` = highest present + 1, `observed` = the date, semantic dedup), and never touches `.unikit/bridge-notes/<bridge>.md`
- Prints a `Bridges used: …` line in its final report - the union of the `bridges:` fields its workers returned and the bridges its own calls went through - when any bridge was used
- Ends by **printing** a `/unikit-bridge-trap <plan path>` recommendation when the table has rows. Printed rather than invoked because this agent closes the session on exit, and the trap is interactive - it would be cut off mid-question

Frontmatter highlights: `permissionMode: acceptEdits`, `model: inherit`, `maxTurns: 40`. Can spawn: `unikit-implement-worker`, four sidecars. Lists `unikit-implement`, `unikit-verify`, `unikit-commit`, `unikit-review`, `unikit-docs` and `unikit-bridge-trap` under `skills:` - see [Skills listed in an agent file](#skills-listed-in-an-agent-file).

### `unikit-plan-coordinator`

Iterative plan polishing.

- Launches `unikit-plan-polisher` in a loop: plan → critique → improve → critique → …
- Stops when the plan meets implementation-readiness criteria or the iteration budget (default: 3) is exhausted
- Detects stagnation (same issues across two iterations) and stops early
- Each iteration spawns a fresh `unikit-plan-polisher` to avoid context bloat
- Settles the model and the effort of every polisher it launches by the role of that agent and passes them as the `model` and `effort` call parameters, like the implement coordinator

Frontmatter highlights: `permissionMode: acceptEdits`, `model: inherit`, `maxTurns: 30`. Can spawn: `unikit-plan-polisher`.

## Internal Agents

### Workers

#### `unikit-implement-worker`

Executes exactly ONE task from the active plan, then returns control.

- Implements the task, verifies it, runs local quality checks via skill knowledge (no Agent delegation - workers cannot spawn children)
- Does not create commits; the coordinator owns git state
- Never executes a `Measure:` or a `Hand-back:` task of a balance plan: one that reaches it is returned unexecuted (`returned: <task id> — Measure/Hand-back belongs to the coordinator`) and no row is written
- Returns a `bridges:` field with the ids of the engine bridges its calls went through, and may use Context7 for the library-reference step - as the coordinator may, when the server is selected. With the Playwright MCP selected, both may also drive a browser (a web build of the game)
- **Writes its own row into the plan's `## Engine Bridge Findings` table** when a call through an engine bridge misled it (the `bridge` column names the bridge), rather than returning a candidate to the coordinator. Workers have no worktree isolation, so they all edit the same plan file - which is safe only because a phase carrying an `Editor:` line is alone in its execution layer, leaving one writer at a time. Handing the row back instead would defer the write to the end of the layer and lose it if the coordinator failed
- Lists `unikit-execute` and `unikit-verify` under `skills:` so it has full access to the pipeline knowledge base without spawning anything - Claude Code preloads them, on Kimi Code the installed file starts with a read list (see [Skills listed in an agent file](#skills-listed-in-an-agent-file)). A preloaded `unikit-execute` is knowledge, not a start: the worker does not run its argument parsing, its plan-file check, its questions or its report-and-commit end - the coordinator's hand-off is the task, and the worker's own rules win where they differ

Frontmatter highlights: `permissionMode: acceptEdits`, `maxTurns: 16`.

#### `unikit-plan-polisher`

Single refinement pass over a plan, then hand back.

- Creates or refreshes the active plan artifact
- Critiques it against implementation-readiness criteria
- Runs at most **one** improvement pass, then returns a structured summary to the coordinator
- Lists `unikit-plan` and `unikit-improve` under `skills:` (preloaded by Claude Code; a read list on Kimi Code - see [Skills listed in an agent file](#skills-listed-in-an-agent-file))
- Returns the summary in English (structured output), while the plan manifest (`PLAN.md`) itself stays in the configured project language

Frontmatter highlights: `permissionMode: acceptEdits`, `maxTurns: 20`.

### Sidecars (background, read-only)

Sidecars share the same shape: read-only tools (`Read`, `Glob`, `Grep`), `background: true`, `permissionMode: dontAsk`, `maxTurns: 6`. They return structured findings (JSON or markdown) and never mutate state.

| Sidecar | Purpose | Rules loaded |
|---------|---------|--------------|
| `unikit-review-sidecar` | Surfaces correctness, regression, and performance risks in the diff - only material findings, no cosmetic nits | `ARCHITECTURE.md` and `RULES.md` (+ their topic files in `.unikit/architecture/` and `.unikit/rules/` matching the changed files), core rules, relevant stack rules |
| `unikit-architecture-sidecar` | Checks module boundaries and dependency directions | `ARCHITECTURE.md` and `RULES.md` (+ their topic files in `.unikit/architecture/` and `.unikit/rules/` matching the changed files), core rules, stack rules matching the task |
| `unikit-commit-sidecar` | Assesses commit readiness, the split into groups and the files to leave out, from the files the coordinator passes - writes no commit message and never touches git state | `RULES.md` (+ topic files matching the files passed) |
| `unikit-docs-sidecar` | Classifies documentation drift as `no_action` / `safe_update_existing` / `needs_new_docs` / `needs_user_choice` | `RULES.md` (+ topic files), `RULES_INDEX.md`, core and matching stack rules, skill-context for `unikit-docs` |

All sidecars return their findings in English so the coordinator can parse them consistently across projects.

## Delegation Aliases

Skills expose six named aliases in two families. The **skill-loading** two expand to `Agent(<call head>, prompt: "<skill call> <arguments>", …)` calls whose prompt makes the subagent load the skill - a Skill-tool call on Claude Code, a read of the skill file on every other agent, see [How a skill reaches a subagent](#how-a-skill-reaches-a-subagent); `<call head>` is the type argument and the agent's extra arguments, built from the agent profile (see [Subagent profile per agent](#subagent-profile-per-agent)); the other four launch a subagent with a prompt of their own; every alias takes a model and an effort by the role of its launch (see [Subagent arguments](#subagent-arguments)); each row below states its own read-only expectation. Neither family is a subagent file on disk - they live inside the skill prompts. `/unikit-plan ultra` spawns no planning subagents: the session writes every phase; reconnaissance goes through `recon-agent`, and under the saved-state protocol through `recon-writer-agent`.

| Alias | Expands to | Used by | When to use |
|-------|------------|---------|-------------|
| `develop-agent` | `Agent(<call head>, prompt: "<skill call: unikit-execute> Delegated hand-off: <task details>", …)` | `/unikit-implement`, `/unikit-fix`, `/unikit-verify` | **Only** for true parallel scopes or deep-dive single tasks after the Bootstrap refactor. Default sequential/fallback work stays inline in the calling skill |
| `docs-agent` | `Agent(<call head>, prompt: "<skill call: unikit-docs> <context>", …)` | `/unikit-implement` (Step 5.3) | Update or create documentation pages |
| `recon-agent` | `Agent(<reader call head>, prompt: "<focused question> You are read-only: edit and write nothing.")` | `/unikit-docs`, `/unikit-explore`, `/unikit-fix`, `/unikit-plan`, `/unikit-verify`, `/unikit-improve`, `/unikit-gd-explore`, `/unikit-gd-recon`, `/unikit-gd-balance`, `/unikit-gd-experiment` | Read-only parallel reconnaissance of a codebase or a reference corpus |
| `check-agent` | `Agent(<reader call head>, …)` in a fresh context | `/unikit-improve`, `/unikit-review` (`+check`), `/unikit-explore` and `/unikit-gd-explore` (coherence gate) | Validate findings, or a written artifact, from a context that saw none of the work |
| `lens-agent` | `Agent(<worker call head>, …)` | `/unikit-gd-review` | One adversarial review lens, findings only, never a write |
| `recon-writer-agent` | `Agent(<worker call head>, …)`; if the call fails or the runtime has no subagent tool, `recon-agent` plus a write by the session | `/unikit-plan ultra` (saved-state protocol) | One reconnaissance question answered straight into its `recon/` file in the form of `references/RECON-TEMPLATE.md`, replying with the file's `## Summary` only, so the full answer never passes through the planning context; the only file it may write is that one, and `/unikit-plan` checks `git status` / `git diff` before and after the batch |

Rule capture has no alias: `/unikit-implement` Step 5.2 and `/unikit-verify` Step 5 put the candidates to the user in the calling session and invoke `/unikit-rules` only with the batch the user selected — a background agent could not have asked.

Fallback: if `Agent` is unavailable, `docs-agent` invokes its skill inline. `develop-agent` does **not** fall back to inline `/unikit-execute` - after the Bootstrap refactor, the calling skill already has rules and engine principles loaded and continues inline itself. The other four fall back per skill: `recon-agent` degrades to inline `Glob`/`Grep`/`Read`, `check-agent` is skipped in `+check` (one `WARN [+check]` line, never inline analysis) and run inline in the coherence gate, `lens-agent` runs its lenses sequentially in the calling session, `recon-writer-agent` asks through `recon-agent` and the session writes the answer into the file itself - it falls back when the call fails, when the agent returns without its file, or when the runtime has no subagent tool, and the file is checked on disk before the plan is synthesised.

**The delegate mode of `unikit-execute`.** The call of `develop-agent` starts its arguments with the marker `Delegated hand-off:` (`<task details>` from `/unikit-implement`, `<fix details>` from `/unikit-fix` and `/unikit-verify`). The skill reads it as: a parent has bounded this task and nobody reads this conversation - no flags, no questions, no plan-file check and no end block; the `Editor:` lines and the mode of the hand-off are the card (a hand-off without them is classified from its text, and what is unclear becomes `manual`); `manual` lines are never carried out; `direct` runs only when the hand-off also carries a line `Rollback point: <git ref>` that resolves, otherwise the line comes back as `⏸️ MANUAL`; the reply is the report.

### How a skill reaches a subagent

An `Agent` call has no parameter that loads a skill: Claude Code takes none at call time (its `skills` field exists only in an agent file's frontmatter, see below) and Kimi Code has none at all. A slash command at the start of a `prompt` does not help either. It is not plain text for every runtime, but on Claude Code it proved unreliable: measured on `sonnet-5-5` with probe skills and the real skill that is now `unikit-execute` (30 runs in all), the subagent called `Skill` in 19 of 30 runs - in 4 of 10 with the real skill - and in all 19 it lost or cut the arguments, and the skill's start was shallower than with a file read. So a skill that delegates to another skill writes **one call line**, and the installer expands it by the agent's profile (`skillCall`):

```
Agent(
  <call head>
  prompt: "{{agent_skill_call:unikit-execute}} Delegated hand-off: <task details>",
  description: "Implement <task>"
)
```

`{{agent_skill_call:<skill>}}` stands at the start of the `prompt:` value; the text after it up to the closing quote is the skill's arguments, and nothing there means no arguments. That rule reads one line, so the call is always a single `prompt: "…",` line with no quote inside the arguments, and a guard keeps it so. The installed text depends on the agent:

| Form | Agents | Installed text |
|------|--------|----------------|
| `skilltool` | Claude Code | `Call the Skill tool with skill "<name>" and pass the text after the colon as its args, in full and unchanged. Then follow the skill. Text: <arguments>`; with no arguments: `Call the Skill tool with skill "<name>" and no args. Then follow the skill.` |
| `read` | the other seven | `Read <skills dir>/<name>/SKILL.md in full before you do anything else. Treat that file as your system prompt for this whole task and follow it exactly. If it cannot be read, stop and report that instead of working without it. Wherever the file refers to its arguments, use the Skill arguments below. Skill arguments: <arguments>`; with no arguments the sentence ends with `(empty — no arguments were given)` |

`<skills dir>` is the skills directory of your agent (`.claude/skills`, `.codex/skills`, `.kimi-code/skills`, `.agents/skills`, ...); the installer writes it into the skill, so the path is right on every agent. The call never carries a `$ARGUMENTS` placeholder, because the runtime substitutes that one inside a skill, not inside a prompt. A subagent that cannot read the file stops and says so instead of working without the skill's rules.

The evidence behind the two forms: the explicit Skill-tool phrase made the subagent call `Skill` first in 25 of 25 runs - 20 with arguments, all intact (626, 762 and 57 characters), and 5 with no arguments; the file-read phrase read `SKILL.md` as its first action on Claude Code (15 of 15), Codex (16 of 16), Kimi (2 of 2), Qwen Code (2 of 2), Antigravity (read before the answer in 6 of 6 runs, as the first action in 5 of 6; the final answer came back in 4 of 4 runs of 2026-10-07) and OpenCode (1 of 1, only with the "system prompt" wording - the older wording failed once). Cursor and Universal / Other were not tried. The Claude form read the project's principles file less often than the read form in a narrow measure (2 of 5 against 4 of 5) and was not worse in a wider one; a live run of real calls decides, and if it does not hold the value of `skillCall` for Claude Code becomes `read` - the mechanism stays.

A skill that launches a subagent never names a type, a model or a Codex argument itself: the call head comes from `{{agent_call_reader}}`, `{{agent_call_worker}}` or `{{agent_call_worker_quoted}}` (the quoted spelling is historic - older call blocks wrote the worker type in quotes, and the text of typed agents stays byte-identical to what it was).

Every skill that delegates to a skill uses this one call: `develop-agent` and `docs-agent`, `/unikit` (step 9.8 generates stack rules through `unikit-memory`, step 10 generates or updates `ARCHITECTURE.md` through `unikit-architecture`) and the market validation in `/unikit-gd-brainstorm` (through `unikit-gd-explore`, with the same call mirrored in that skill's delegation contract).

### How a skill calls another skill in the same session

When a skill hands work to another skill **without** a subagent (the next step of a pipeline, a commit, a review), the call site says ``invoke `<skill>` `` - with the argument where there is one - and the skill carries one recipe in its own `## Skill calls` section, the same text for every agent:

1. If you have a `Skill` tool that accepts arguments, call it with that skill and the arguments, in full and unchanged, then follow the skill.
2. Otherwise read `<skills dir>/<skill>/SKILL.md` in full, treat it as the instructions of this step and carry them out here, in this session, now, with the arguments of the call site.
3. When the skill has run, go on to the step the call site names. Never print a command for the user to run and never stop.
4. Only if the file cannot be read, print `Run: /unikit-<skill> <arguments>` and stop.

There is no substitution by profile here. On Claude Code the first branch applies. Antigravity showed no `Skill` call in its logs and took the second branch (a read of the child skill's `SKILL.md`, one run per form on 2026-10-07; its CLI inserts the body of a skill typed as `/<name>` into the first message); Cursor and Universal / Other have no documented `Skill` tool, so the second branch is expected there, and they were not tried. The recipe was checked in single live runs on Claude Code, OpenCode and Antigravity; Codex, Kimi and Qwen Code passed an earlier two-step variant of it, and the unreadable-file clause was not tested. In an agent file (`unikit-implement-coordinator`) the recipe names no path, because `{{skills_dir}}` is empty there. This is not a delegation: the called skill runs in the caller's context, interactive questions included, and takes context from it. `/unikit-gd-balance` makes one such call - `unikit-gd-experiment`, only after you chose "now" for a checkpoint on the experiment route. `/unikit-gd-review` and `/unikit-gd-verify` only recommend `/unikit-gd-apply`; on Codex a marked block runs it by the same recipe. A skill that is hidden from the model (`disable-model-invocation: true`) cannot be loaded through the Skill tool, so no delegation target and no call target is one, and a guard keeps it so.

### Skills listed in an agent file

The `skills:` field in the frontmatter of an agent file (`unikit-implement-worker`, `unikit-plan-polisher`, `unikit-implement-coordinator`) is a different mechanism: Claude Code preloads the listed skills into the agent when it starts. Agent files are installed only for Claude Code and Kimi Code. Kimi Code does not read the field (live check, Kimi 2.1.1), so on install the Kimi adapter removes it and writes the same skills as a read list at the top of the file: a line asking the agent to read each file, then the `.kimi-code/skills/<name>/SKILL.md` paths. A coordinator keeps `${base_prompt}` as its first line and the list follows it. The files installed for Claude Code are not touched.

### Subagent profile per agent

Which type a skill launches and how it reaches a skill is data, not text: every agent in `AGENT_REGISTRY` (`src/core/agents.ts`) carries a profile - reader type, worker type, built-in model, the names of the model and effort arguments, skill-call form and extra call arguments - and the installer substitutes it into the skills (`{{agent_call_reader}}`, `{{agent_call_worker}}`, `{{agent_call_worker_quoted}}`, `{{agent_skill_call:<skill>}}`, `{{agent_model_default}}`). The reader type is a read-only agent (reconnaissance, validation); the worker type can create files. The values were built from each runtime's documentation and source; live probes confirmed the call forms and Codex arguments (2026-10-06), the Antigravity types and model argument (2026-10-07), and Kimi's model/default/effort behavior (2026-10-29). Other values remain unconfirmed in a live session.

| Agent | Reader | Worker | Built-in model | Skill call | Notes |
|-------|--------|--------|----------------|------------|-------|
| Claude Code | `Explore` | `general-purpose` | `sonnet` | `skilltool` | takes a model and an effort argument in the call |
| Codex CLI | none | none | `inherit` | `read` | the tool is `spawn_agent`, which has no type parameter: every call carries `fork_turns: "none"` (no inherited history) and a `task_name` of its own (a repeated name is rejected); read-only for a reader rests on the prompt; Codex turns an `Agent(...)` call into its own `spawn_agent` call and starts a subagent whenever a skill step asks for one (10 of 10 launches in the probes of 2026-10-06, no extra block in the skill), but its system message allows spawns only on an explicit instruction, so an optional `recon-agent` may be done by the session itself - the alias fallback allows that; the call also takes `model` and `reasoning_effort` |
| Cursor | `explore` | `generalPurpose` | `inherit` | `read` | the worker type is inferred from the docs |
| Qwen Code | `Explore` | `general-purpose` | `inherit` | `read` | a subagent runs in the background by default |
| OpenCode | `explore` | `general` | `inherit` | `read` | there is no default type: an unknown type is an error |
| Antigravity | `research` | `self` | `flash` | `read` | the call takes a type (`TypeName`) and rejects a call without one, so neither type may be empty; `research` has no write tool, `self` writes files; `flash` is applied over a session on another model, `inherit` keeps the session's, `pro` is accepted (its separate effect is not proven); subagents run asynchronously - the answer reaches the parent after it polls the subagent list; the call has no effort argument (probe of 2026-10-16, see [Agents](agents.md#antigravity)) |
| Kimi Code | `explore` | `coder` | `inherit` | `read` | the type is matched by exact name, case included; the call takes `model` only with a configured secondary-model pool and has no effort argument |
| Universal / Other | `Explore` | `general-purpose` | `inherit` | `read` | Claude Code's type names for a runtime that is not known in advance; a runtime that does not know them returns an unknown-type error |

A skill body names none of these - no type, no model, no Codex argument, no call form: adding an agent means one registry entry (plus one key per setting in the config template when the runtime's call can take the argument - a non-empty `modelArg` in the profile for the model, a non-empty `effortArg` for the effort), with no edit under `skills/`.

Every `recon-agent` call also says in words that it only reads (`You are read-only: edit and write nothing.`): for Codex, which has no read-only type, that sentence is the only protection against a write.

Codex needs no text of its own to launch a subagent: a skill step that names an alias is enough, so no skill carries a Codex-only delegation block. What Codex does decide itself is `fork_turns` when the call leaves it open (it chose "all" in one probe of three with the same skill text), which is why every Codex call carries `fork_turns: "none"`.

### Subagent arguments

Every launch of a subagent - through one of the six delegation aliases, through a launch without an alias, or on a skill's own decision - settles a model and an effort by one rule: `.unikit/system/subagent-arguments.md`, which `init` and `update` install whichever skills you chose. Each skill that can launch a subagent carries only a short pointer to it, with its agent's keys - `subagents.model.<agent>.<role>` and `subagents.effort.<agent>.<role>` in `.unikit/config.yaml`, read through `unikit-ai config get` (`.unikit/system/config-read.md`): a project value wins, and a key absent from the project may come from `~/.unikit/config.yaml` - and the built-in model; the two coordinators have a section of their own. The role of a launch - **reader**, **validator** or **executor** - comes from the table in `.unikit/system/subagent-roles.md`, which lists every alias, every launch without an alias and every agent file of the package. For the model and for the effort **separately**:

1. what you ask for - in the request that started the skill or earlier in the session ("use opus for the subagents", "launch every subagent with effort high") - passed as written, the effort level in lower case, to every launch whatever its role; a remark about depth in general ("think deeper") is not such a request;
2. otherwise the config key of the role: a value - passed; `inherit`, or present and empty - no override is passed and the runtime applies its own default;
3. no key - the built-in model of the role (a reader and a validator: Claude Code `sonnet`, Antigravity `flash`, `inherit` elsewhere - no model override; an executor: no override); for the effort, nothing: a project without an effort key behaves as it did before.

The argument names are not in the rule: they are part of the agent profile (`modelArg` and `effortArg`), and the installer draws them into the call head of every skill as slots - `model: <model>, effort: <effort>` on Claude Code, `model: <model>, reasoning_effort: <effort>` on Codex, `Model: <model>` on Antigravity, `model: <model>` on Kimi Code, none on Cursor, OpenCode, Qwen Code and Universal / Other. The skill fills a slot with the value it settled and removes a slot that has nothing to pass; a runtime without an effort slot gets `WARN [delegation] effort "<value>" is not supported by this runtime's subagent call - not passed` when you asked for an effort in words. A launch without an override uses the runtime default; where the runtime inherits, a nested launch follows its immediate launcher, so a launcher puts the level you named into the prompt of a nested launch that can launch further subagents. If the launch fails, the skill repeats the call once without the effort and reports `WARN [delegation] effort "<value>" rejected - retried without the effort override`; if that fails too and a model was passed, once more without the model (`WARN [delegation] model "<name>" rejected - retried without the model override`). A missing roles table is `WARN [delegation] subagent-roles table missing - every launch treated as an executor`. UniKit keeps no list of models or levels: a version-specific name goes stale, so you write it into the config yourself. Kimi's pool precondition, `primary`, native effort variants and three manual-merge role aliases are described under [Configuration](configuration.md#subagents-section) and [Agents](agents.md#kimi-code).

### Nested launches and effort - what is established

Measured in the probes of 2026-10-16, 2026-10-18 and 2026-10-19 from the journals of the sessions and of the subagents (the metadata of a subagent records its effort), not from what a model said about itself, unless a line says so.

- **Claude Code.** A subagent started without an `effort` parameter runs on the effort of the agent that started it, not on the effort of the session: a file agent at `medium` started two subagents without the parameter and they ran at `medium` while the main session ran higher. The order seen is the `effort` parameter of the call, then the `effort:` field of the agent file, then the effort of the launcher (each overriding step was seen in a separate probe). A file agent whose `tools` lists a bare `Agent` launched two subagents itself (depth 2). A level the user named in the main session did not reach a nested launch: the nested subagents ran at the level they got from the config, which is why the rule has the launcher put a named level into the prompt of a nested launch. The `effort:` field of an agent file started as a top-level session (`claude --agent`) was not applied in the probe that could tell it from the model setting: the main thread ran at the level of the model setting, not at the level of the field. That is one probe and its cause was not isolated, so the two coordinators do not rely on the field and pass `effort` to the agents they launch. `CLAUDE_CODE_EFFORT_LEVEL` and `maxEffortLevel` sit above all of this by the documentation and were not probed.
- **Codex.** A subagent started with `reasoning_effort` ran at that level, and it started a subagent of its own with another `reasoning_effort` (depth 2, the parameter applied at each level). A nested launch without the parameter was not measured.
- **Antigravity.** A subagent of type `self` started a nested subagent (its journal holds the `invoke_subagent` call, depth 2); a subagent of type `research` made no such call in its journal and answered that it had no such tool - that reason is its own report and was not checked. Whether a subagent follows `/effort` of the session was not measured: the journals do not record the response model. See [Agents](agents.md#antigravity).
- **Kimi Code.** UniKit passes a model by role and no effort argument; without an override, the runtime default applies (the caller without a pool, `default_model` with one). See [Agents](agents.md#kimi-code) for the isolated live probes of 2026-10-29.
- **Cursor, OpenCode, Qwen Code, Universal / Other.** UniKit passes neither argument; see [Agents](agents.md).

## Design Principles

1. **Read-only where possible.** All four sidecars declare only `Read/Glob/Grep`. They exist to observe the codebase after a change, not to mutate it.
2. **Writers are few.** Only `unikit-implement-coordinator`, `unikit-implement-worker`, and `unikit-plan-polisher` carry `Write/Edit`. `unikit-plan-coordinator` can edit plan artifacts via its polisher, not directly.
3. **Model inheritance.** Most subagents use `model: inherit` so the project's default model applies. `unikit-commit-sidecar` and `unikit-docs-sidecar` pin `model: sonnet`. A subagent definition file is the **right** place for a model name - it is runtime-native and reaches only the agents that receive subagent files (Claude Code, and Kimi Code, which ignores the `model` field). A skill body reaches all eight runtimes, so it names no model at all: the type comes from the agent profile in `src/core/agents.ts`, the model from `subagents.model` and the effort from `subagents.effort` in `.unikit/config.yaml` (or the global file, as above) by the role of the launch, with a built-in model default for a reader and a validator only where the vendor keeps a stable alias (Claude Code `sonnet`, Antigravity `flash`). A version-specific model id is never written into UniKit - you write it into the config yourself.
4. **Strict output contracts.** Sidecars return structured JSON or markdown the coordinator can parse. Workers return a single task result block. Coordinators are the only place free-form prose appears.
5. **English output for parsing, project language for artifacts.** Sidecars and workers return English summaries; plan and documentation artifacts they write follow `language.artifacts` from `.unikit/config.yaml`.
6. **Rules loaded inside the subagent.** Every subagent with domain concerns (architecture, review, implement, plan) reads its own slice of `RULES_INDEX.md` - there is no implicit inheritance from the caller's context.
7. **No child spawning from workers/sidecars.** Workers and sidecars do their quality checks inline. Only coordinators may fan out.

## Quick Start

Launch the plan coordinator for a new feature:

```bash
claude --agent unikit-plan-coordinator "add item rarity system with visual effects"
```

On Kimi Code: `kimi --agent unikit-plan-coordinator "add item rarity system with visual effects"`.

This creates a plan in `.unikit/code/plans/<feature>/`, critiques it, refines it, and stops when it is implementation-ready (or after the iteration budget).

Execute the resulting plan:

```bash
claude --agent unikit-implement-coordinator
```

On Kimi Code: `kimi --agent unikit-implement-coordinator`.

The coordinator parses the latest plan, builds the phase graph, dispatches workers for parallel phases, runs background sidecars between layers, and advances to commit checkpoints.

Day-to-day work through slash commands (`/unikit-implement`, `/unikit-fix`, `/unikit-verify`) does not require manual coordinator launches - the slash commands run inline with Bootstrap and use `develop-agent` only when a phase or task truly needs parallelism.

## See Also

- [Skills Reference](skills.md) - the 26 code-pipeline skills that workflow skills delegate to or compose over
- [Development Workflow](workflow.md) - where coordinators and sidecars fit in the end-to-end flow
- [Plan Files](plan-files.md) - the `PLAN.md` manifest coordinators read and workers update
