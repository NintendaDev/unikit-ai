[← Development Workflow](workflow.md) · [Back to README](../README.md) · [Subagents →](subagents.md)

# Skills Reference

## How skills ask you questions

Every skill that asks you a question follows `.unikit/system/user-questions.md`: what is being chosen and what each option changes is printed first as a numbered list, then the question goes through the question tool of your agent with the recommended option first, and the run waits in the same turn until you answer. One question settles one thing: an option never carries a second decision you have not taken yet - whether tests are written or run, a commit, a push, a deletion - that one comes as a question of its own. A question you answer in your own words (a name, a description, a list of numbers) goes through the tool too, with likely answers to pick or replace - you write your own in the free-text answer. Numbered text and the end of the turn come only when your agent has no such tool.

## Help & Navigation

### `/unikit-help` - framework navigator

Not sure what to do next, or which skill to use? Start here.
```
/unikit-help                          # short diagnostic (one question)
/unikit-help how do I start coding     # routed straight to the right flow
/unikit-help which skill fixes a bug
```
- Read-only navigator: diagnoses your intent and points you at the right skill/pipeline — it never does the work itself
- No arguments → asks one short diagnostic question instead of dumping a manual
- Covers the whole framework: setup, the code pipeline, testing, the game-design module, rules/memory, and "which skill for X"
- Knowledge base lives in `skills/unikit-help/references/`

---

## Setup Skills

### `/unikit` - project setup

Scans your game project and sets up AI context:
```
/unikit
```
- Scans the real tech stack from **engine-specific** sources - the scan list is not hardcoded, it comes from the installed `references/ENGINE_RULES.md` (package manifest, plugin directories, third-party asset folders, project settings). That file is one of the skill's [engine files](extensions.md#engine-files): any skill - a base skill, a skill of an extension or a replacement - can carry them, and the project receives those of its engine. Your own project code is deliberately excluded: on Unity, `Assets/Modules/*/` is *not* treated as a framework
- Bootstraps `.unikit/config.yaml` - the user-editable source of truth for language, git, and workflow
- **Also actualizes an existing config.** On a project that is already set up, ask to "update the config", "add missing settings" or "fix my config" and Step 0 dispatches to a config actualization mode instead of bootstrapping: it compares the file against the current template, appends template literals silently, asks about placeholders and out-of-domain values, reports keys it does not recognise without deleting them, and never touches `language.rules` / `language.technical_terms`. Steps 1-11 do not run - see [Configuration](configuration.md#how-new-keys-reach-an-existing-project)
- **Offers a menu on a project that is already set up.** When `.unikit/config.yaml` exists and your request does not ask for the config update, Step 0 opens a returning-project menu instead of repeating the setup: it prints what the project looks like and offers the actions that fit - update the config, check the bridges' environment, create rules for new frameworks, refresh the description - and runs only the one you pick. The full bootstrap is the last of them. See [Configuration](configuration.md#how-new-keys-reach-an-existing-project)
- Generates `.unikit/DESCRIPTION.md` (project specification) and `AGENTS.md`
- Bootstraps the knowledge base under `.unikit/memory/` via the rules registry - the `code` module always, plus the `gamedesign` design library when its skills are installed
- Invokes `/unikit-architecture` for architecture guidelines
- At the end of setup checks the engine bridges - for the Unity CLI whether it is installed and the Pipeline package is in the project - and offers `unity pipeline install` only after you confirm.
- **Does NOT implement** - only sets up context

### `/unikit-architecture` - architecture analysis

Generates architecture guidelines:
```
/unikit-architecture
```
- Reads `.unikit/DESCRIPTION.md` for project context
- Analyzes folder structure, assembly definitions, dependency patterns
- Generates `.unikit/ARCHITECTURE.md` with folder structure, dependency rules, communication patterns
- Three modes, chosen by a keyword or by what you ask in plain words: `generate` (no file yet), `update [text]` (rescan and add what is missing; nothing already written is removed, and a fact you name is recorded word for word) and `optimise` (split a large file into a root and topic files in `.unikit/architecture/`, with a preview first and nothing deleted). No mode named: an empty file is generated, a file with content is updated
- Topic files load only when the work matches their `Load when` - see [Architecture topics](dynamic-memory.md#architecture-topics)
- Called automatically by `/unikit` during setup, but can also be used standalone

---

## Workflow Skills

These skills form the core development loop. See [Development Workflow](workflow.md) for the full diagram and how they connect.

### `/unikit-explore [ultra | topic]` - discovery before planning

```
/unikit-explore real-time multiplayer sync
/unikit-explore the inventory system is getting complex
/unikit-explore real-time-multiplayer-sync               # The first example's slug → continues it
/unikit-explore ultra save-system trade-offs              # Adds adaptive artifacts and a log written as you talk
```
- Thinking-partner mode for exploring ideas, constraints, and trade-offs without implementing code
- Reads project context (DESCRIPTION.md, the ARCHITECTURE.md root and its topic files that match the subject, RULES.md) and the knowledge base
- Saves results to `.unikit/code/researches/<slug>/` with `RESEARCH.md` (the manifest — header, `## Active Summary` between markers, `## Findings`, an append-only `## Sessions`), plus `SOURCE.md` for prompt-based explorations — a **verbatim** log, where your answers are quoted rather than summarised, written when you agree to save (in ultra: as the conversation happens) — and adaptive artifacts in ultra
- An ordinary exploration writes nothing to disk until you agree to save: you can just talk, and a conversation you never save leaves no trace. Saving writes the log first, then the manifest, the registry and the gate. In **ultra** the log is written as the conversation happens, so the research folder appears on disk **before** you are asked to save, from the moment the conversation has become a research: a requirement was stated, a decision was taken, you corrected the agent. A one-off question leaves nothing behind there either. Writing the log is not saving the research — no manifest, no registry, no coherence gate — and the research is still saved only when you agree to it
- A folder holding a `SOURCE.md` and no manifest is an **unfinished** research: an ultra session that ended before it was saved, or a save that stopped after the log. It stays out of `researches/INDEX.md`, is announced there by name, and is resumed with `/unikit-explore <folder>`
- The skill's own questions (save this research, the folder name, the gate's question) are not written into the log; if the context was compacted so that your earliest words are gone, the log says so, and the requirements resting on them come back to you in the readback as inferred
- Before the save is confirmed the agent **reads back** the requirements you have not actually seen — the ones it inferred itself, the ones that depart from what you said, and the ones whose wording admits two different implementations. What you stated unambiguously is not shown. Anything left unconfirmed is demoted to an open question rather than travelling on as the planner's input. Each such requirement is its own question — pick an option or answer in your own words; an agent without a question tool prints the same options as a numbered list and waits for your answer.
- Re-running on an existing slug **continues** that research instead of opening a second folder; `researches/INDEX.md` is regenerated from disk on every save, so there is no separate rebuild command
- Retired reference files do not linger: `unikit-ai update` reinstalls a changed skill from a clean directory, so they disappear on the next update (only a fresh `init` copy is additive)
- The `ultra` keyword adds adaptive artifacts to the research folder - a C4 view, ADRs, a dependency graph - written by relevance rather than by checklist and indexed from the research's `## Artifact Index`; it also makes the dialogue log write itself while you talk. Recognised as the leading token or in your own wording ("ultra research"), never inferred from the topic's size
- Every save — regular and ultra alike — ends with a **coherence gate**: it re-reads the written files from disk (never the conversation, which does not survive a `/clear`) and checks that the brief stands on its own, does not silently contradict the result, and separates evidence from inference. A mismatch must quote both sides verbatim, so a pass cannot simply be asserted. The gate runs **at most two passes**: zero blocking findings is a pass, a material or cosmetic remainder is recorded rather than held against the save, and blocking findings surviving the second pass stop the gate and ask the user instead of starting a third. The read-only pass goes to a fresh context that receives the path of the gate's reference file rather than its text, and returns a report whose `Next:` line — pass, repair, ask or hold — the saving session acts on, so an ordinary save reads no reference file at the moment its context is fullest; without an agent the pass runs inline. If the gate's reference file is missing it prints `WARN [coherence]` and still saves, rather than losing an exploration that already happened
- **Merge mode** - ask to merge a named branch into the current one and it reads that merge before it happens: `git merge-tree` predicts the result without touching your working tree, and the saved research gives an agent a directive for every conflict, so you resolve none yourself. Fetching the named branch still asks your permission
- **Experiment grounding** - a topic that names an experiment (an `EXP-<nnn>`, a path to an `experiment.md`, or "the latest experiment") grounds the exploration on that card: it reads the card, writes nothing to the experiment store, and the saved summary carries an `Experiment:` line and a `Next step:` command - `/unikit-plan EXP-<nnn>` for a card ready for planning, otherwise `/unikit-gd-experiment`. An experiment named in words is found through the lookup of `/unikit-gd-experiment` and always confirmed by you first
- When direction is clear, transition to `/unikit-plan`

### `/unikit-plan [fast|full|ultra|add|--list] [--base <branch>] <description>` - plan the work

```
/unikit-plan Add item rarity system              # Asks which mode
/unikit-plan fast Add sound effects manager       # Quick plan, no branch
/unikit-plan full Add item rarity system          # Git branch + full plan
/unikit-plan add Add visual effects to rarity     # Extend existing plan
/unikit-plan --list                               # List available plans
/unikit-plan full --base main Add new feature     # Specify base branch for full mode
```

Four modes:
- **Fast** - no git branch, saves plan to `.unikit/code/PLAN.md` (single flat file)
- **Full** - optionally creates a git branch (`<git.branch_prefix><name>`), asks about tests, documentation and roadmap linkage, saves plan
- **Ultra** - same folder and branch behavior as Full, plus one file per phase. Strictly opt-in: **user-named, never model-inferred**. Recognised wherever the request sits in the sentence and in any language ("ultra plan", "ультраплан", "make an ultra plan for the inventory"), but never offered (except in a merge plan, where the mode question offers it, and in a set of two or more experiment cards, where it recommends it) and never chosen because a feature looks big. Wording that only asks for care ("plan this thoroughly") is not ultra - the skill asks instead
- **Add** - extends an existing plan with new tasks (never creates a branch)

Fast, Full and Ultra modes explore your codebase for patterns, create dependency-ordered tasks with effort estimates and file paths. Includes commit checkpoints for 5+ tasks. Generates one `PLAN.md` manifest carrying both the checklist and `## Technical Context`. Ultra additionally splits the plan into one file per phase, each satisfying a Required Detail Gate, so a smaller model can execute what a stronger one planned; its manifest also carries an optional `## Architecture and Decisions` for decisions that bind two or more phases. Add mode extends an existing plan in place: it explores the codebase only when the change needs it, and refuses an ultra bundle (use `/unikit-improve` for that).

Step 4.6 asks its two questions of the **union** of the catalogs of every selected bridge; a bridge that could not be read makes the answer "unknown", never "no". A CLI that does not accept the listing form of its card is printed as a `WARN`, with the advice to compare the version with the floor and update, instead of hiding behind "the editor did not answer"; the answer is still "unknown".

- **Modules** - full and ultra plans are always sliced into modules the base branch can take whole, listed under `## Modules` when there are two or more (or one longer than four phases, with a `why long:` note); a module boundary is a layer barrier, and a commit range never crosses one. With `git.pull_requests.checkpoints: true` every module but the last ends with a **PR checkpoint task**. The manifest records `Planned at:`, the commit the plan's work starts from
- **Two ultra writing protocols** - standard by default, or with saved state in the plan folder's `.planning/` (chosen by the first ultra question; a standard plan over 12 phases is offered the switch); saved state survives a compaction and resumes with `/unikit-plan ultra <name>`
- **Merge plan** - asked to merge a named branch into the current one, it analyses the merge itself (or reuses a fresh merge exploration) and writes the plan that carries it out: `fast` in `.unikit/code/PLAN.md`, `full` or `ultra` in `.unikit/code/plans/merge-<slug>/`, always on the current branch. The mode question has three options, `ultra` last and never recommended; the merge commit is made by the plan's own last merge task, not by `/unikit-commit`
- Given a Balance Checkpoints file (a `CHECKPOINTS.md` path, a folder or slug under `.unikit/gamedesign/balance/`) it finds the current point itself and plans only up to it: a `## Balance Context` snapshot, `Measure:` and `Item:` tasks, a final `Hand-back:`; it never creates or switches a branch for such a plan
- Given experiment cards (a path to an `experiment.md`, an `EXP-<nnn>`, a folder, or several of them) it builds **one** plan from a `## Experiment Context` snapshot of the cards, on its own `experiment/<date>-<topic>` branch (`full` and `ultra` always ask, `fast` only when the current branch is not an experiment branch - unlike any other fast plan); the defaults are `Testing: no`, `Docs: no`, no PR checkpoint tasks and no roadmap milestone
- An experiment named in words ("make a plan for the latest experiment") is resolved first through the lookup of `/unikit-gd-experiment` and **always confirmed** by you (title, state, version) before the experiment branch starts. Researches whose summary has an `Experiment: EXP-<nnn>` line for a card join the plan: a code research under `## Based on`, a design research as context inside `## Experiment Context` (no hash, no drift tracking)
- An explicit request for an experiment plan ("make an experiment plan from the latest game-design research") builds the same plan without cards (`references/experiment-source.md`). The source is a design research - a path, or named in words: the planner looks in `.unikit/gamedesign/researches/`, takes the latest completed one and **always confirms it** with one line - or a file, a description in the request, or simply what you described earlier in the conversation (a bare "launch the experiment branch" after you talked an idea through is enough). `## Experiment Context` then holds a prototype brief instead of the cards. The planner builds what the source says and asks one question when it does not say what to test or build; the mode question offers `fast` and `full` (ultra only when you name it). A feature that is merely about experiments, such as an A/B switch, is an ordinary plan

### `/unikit-improve [--list] [@plan-folder] [+check] [prompt]` - refine the plan

```
/unikit-improve                                          # Resolve + announce the plan, then improve
/unikit-improve add validation and error handling        # Improve with specific focus
/unikit-improve --list                                   # List available plans
/unikit-improve @.unikit/code/plans/core-loop            # Improve specific plan
/unikit-improve +check                                   # Validate refinements before applying
```
- Second-pass analysis: finds missing tasks, fixes dependencies, removes redundant work
- Performs deeper codebase analysis than initial `/unikit-plan`
- Shows diff-like report before applying changes
- `--list` shows available plans; `@<path>` targets a specific plan folder
- **Builds on the plan's reconnaissance** when the plan kept it (`recon/`, an ultra plan written with saved state): each recon file is a topic, with the phases it covers, their open tasks and how fresh it is (paths changed since its `HEAD`). Without a prompt it shows the topics and asks what to improve - all fresh topics with open tasks by default, or chosen ones, or the whole plan as before; with a prompt it takes only the topics the prompt touches. Fresh reconnaissance replaces a new exploration, changed paths are explored again, the plan's logic (dependencies, modules, commit ranges) is checked across the whole plan either way, and only heads and single sections of recon files are read. The reconnaissance itself is never edited
- `+check` runs the refinements past a **fresh-context validator** before they are applied - a read-only subagent that drops, modifies, or reclassifies findings it cannot substantiate. If the validator fails to launch, the pass is skipped: every finding is kept and a single `WARN [+check]` line is printed
- A balance plan: synchronises the plan with the current point by small edits keyed on `Item:`, never goes past `Hand-back:`, never touches `## Measurements` or the balance document

### `/unikit-implement [--list] [@folder] [selector]` - execute the plan

```
/unikit-implement                    # Continue all pending tasks
/unikit-implement --list             # List available plans
/unikit-implement status             # Show progress without executing
/unikit-implement Phase 3            # Execute only Phase 3
/unikit-implement Phases 1-3         # Execute Phases 1 through 3
/unikit-implement Phases 5-6, tests at the end of phase 6   # One test run for the range, no question
/unikit-implement Tasks 2.1 2.3 5.2  # Execute specific tasks
/unikit-implement core-loop          # Find plan by name
/unikit-implement @.unikit/code/plans/core-loop            # Explicit plan path
```
- Resolves the plan, reads its manifest and then the project's skill-context rules
- Executes tasks one by one with commit checkpoints. At a checkpoint you can answer **Yes, and from now on commit without asking**: every later commit of the session - the next checkpoints, the commit before a direct editor edit, the final one - is then written and made by `/unikit-commit` without a question and without a push. Safety errors (a secret, a missing companion file) still stop the commit. The choice lasts until the session ends; `/clear` forgets it, `/compact` does not
- Bootstraps rules and engine principles once (`.unikit/system/dev-principles.md` + core rules) and implements tasks inline with `Read/Edit/Write/Bash`. The `develop-agent` alias is used only for true parallel scopes or deep-dive single tasks
- Supports selective execution by phase, task numbers, or feature name
- On a branch with its own plan, that plan is used while the requested work — the named phases, or the whole plan — is still pending in it, even when a flat `.unikit/code/PLAN.md` also exists; only a finished branch plan next to an unfinished fast plan brings a question: run the fast plan?
- When the call covers two or more test-checkpoint tasks, asks once — before the first task, together with the uncommitted-changes question — whether to run the tests once at the last point or at every point; words in the call (`tests at the end of phase 6`) answer in advance. A merged point's own non-run steps (a negative control, a manual smoke) are performed at the surviving point
- A phase's test checkpoint runs every test by default; with `testing.run.use_affected_modules: true` it runs only the changed modules and the modules that depend on them, always in one launch: the scope is closed before the first start, and a repeat after red is one launch of the whole scope. The plan's final full run is closed by reuse when the code has not changed since the last run of every test
- Writes tests for logic and system values, never for tunable data or authored content. After the result is handed over, the edits you ask for go in without tests until you say "accepted"; then the tests for the changed logic are written and run once — see [Tests follow acceptance](workflow.md#tests-follow-acceptance)
- Reads only what the plan needs: the ultra reader contract only for an ultra bundle, the test-run rules only under `Testing: yes`, the editor procedures of `dev-principles.md` only when the plan carries an `Editor:` task
- `@<path>` bypasses auto-detection for explicit plan targeting
- At a **PR checkpoint** it commits the module and asks once: check the module (`/unikit-verify` on its phases, `/unikit-review` of its commits), run `/unikit-pr` and continue, stop here, or merge into the next PR — answers can be given in advance (`combine PRs`, `stop at PR points`, `run /unikit-pr at PR points`). While a plan has PR checkpoints, the run never pushes. In an ultra plan it checks, at a module boundary, whether the evidence the next module was planned on has changed
- While a merge is unfinished (a `MERGE_HEAD` exists) the uncommitted-changes question has no stash option: stashing would silently drop the merge
- A balance plan: `Measure:` tasks write rows into `## Measurements` (route by principle A9 and ladder D3, never `⏸️ MANUAL`), an unobtainable result waits as `⏳ AWAITING RESULT`, and `Hand-back:` builds the report and prints the return command last

### `/unikit-fix [bug description]` - fix and learn

```
/unikit-fix NullReferenceException in CustomerItemView.OnInit
```
- Two modes: **Fix now** (immediate) or **Plan first** (creates `.unikit/code/FIX_PLAN.md`)
- Investigates codebase to find root cause
- Applies the fix and, outside a review loop, suggests a regression test when the defect is in logic or a system value; inside a review loop the test waits for acceptance
- Outside a review loop, asks once before running the tests and names the scope, unless your words already ask for a run: `Run them` comes first for a narrowed scope, `Do not run` for the whole project. The scope is every test by default, or only the changed modules and the modules that depend on them with `testing.run.use_affected_modules: true`, always in one launch. The answer covers that run and one repeat after a red result (one launch of the whole scope, with no new question even if it grew); any further run is asked again. In a project with no tests yet it notes that instead of failing
- Creates a **self-improvement patch** in `.unikit/code/patches/`
- Every fix makes the AI smarter through `/unikit-evolve`
- While a merge is unfinished it does not offer to stash your changes, for the same reason as `/unikit-implement`

### `/unikit-verify [--strict] [Phases N-M] [feature-name]` - check completeness

```
/unikit-verify                           # Verify implementation against plan
/unikit-verify --strict                  # Strict mode - zero tolerance for gaps
/unikit-verify customers-system          # Verify specific feature
/unikit-verify Phases 3-5                # Check one module: its tasks and its range only
```
- Goes through every task in the plan and verifies the code actually implements it
- An engine gate is lifted only after it was tried on every available bridge, in the order the project sets; a bridge that is not available is named in a line
- Checks build, the test run the plan recorded (it starts no test run itself; `--strict` asks to run the full suite when the record no longer matches the code), leftover TODOs, plan-vs-code drift
- Context gates: checks architecture/rules alignment
- If gaps found, suggests `/unikit-fix <issue summary>`
- Strict mode recommended before merging
- Takes the base branch from `git.base_branch`, and the plan's changed files from the commit it was planned at as well as from the base — modules already merged into the base branch stay in scope
- `Phases N-M` checks one module: only its tasks and its range, the module's test state from `## Test Runs` instead of the `Full run:` check (no question under `--strict` either), no design stamp. A PR checkpoint task is read from its checkbox
- After a clean check of a whole plan it offers **Pull request — run /unikit-pr**
- A balance plan: checks the validity of the data (runs, build, known-answer check) and the report, not whether the balance is good; reports `WARN [balance-drift]` when the live point has moved on, reading only the header of the checkpoints file

### `/unikit-commit [scope]` - conventional commits

```
/unikit-commit
/unikit-commit inventory
```
Creates conventional commits with engine-aware checks:
- Analyzes staged changes (`git status` + `git diff --cached`)
- Verifies companion/metadata file pairing where the engine requires it (Unity `.meta` files and their equivalents)
- Checks for binary assets, secrets, engine-ignored directories
- Writes the subject and body for the team: what changed and what it gives, then at most three lines of technical detail
- Links the plan with a `Plan: <folder>` trailer instead of phase and task numbers
- Follows conventional commits format (feat, fix, refactor, etc.)
- Suggests commit splitting for unrelated changes, and never lets unstaged edits into a split commit; while a merge is in progress it never splits at all, since a split would drop the merge
- Offers to push after commit. In a plan with PR checkpoints the push takes the current state by default, and inside a module asks whether to push everything or stop at the end of the last finished module. `/unikit-implement` and the coordinator pass `no-push`, so an automatic commit never pushes
- A run is quiet and speaks your interface language (`language.ui`): it shows a problem only when a check finds one, then the message (written in `language.artifacts`), the question and one result line - no narration of passing checks, no word about a setting such as `git.skip_push_after_commit`
- **Auto mode** — when `/unikit-implement` runs with auto-commit on, it passes `auto`: the message is still written and printed, but committed without the confirmation question, with no split question and no push. A safety error still stops the commit and asks

### `/unikit-pr [remind | create | merge]` - write, open and safely merge the branch's PR

```
/unikit-pr                     # Open or update the branch's PR at the configured level
/unikit-pr remind              # Only write the PR text, the push command and the link
/unikit-pr merge               # Open or update, then merge when it is safe
```
- The one author of pull requests. The text is one feature per line, in plain words, written from the plan's modules (`## Modules`, the tasks' `WHY:` lines) or, without a plan, from the commits and the code itself - the code is the source of truth, commit subjects are hints
- Levels `remind` / `create` / `merge`, capped by `git.pull_requests.max_level` (default `create`); a request above the ceiling acts at the ceiling and says so. Without the GitHub MCP, or when `origin` is not on GitHub, every level prints the text instead
- The PR is the current state of the branch (`HEAD`); inside a module of a plan with PR checkpoints it asks whether to include everything or stop at the end of the last finished module - it never cuts silently. Uncommitted changes are not part of the PR, and it says so
- One PR per branch: none open - it opens one; one open - it updates its title and text, and the new module is already in it
- Merges only with a merge commit, and only when merging brings nothing from the base branch, GitHub says the PR can be merged, and you confirm; the test state is shown before the question, never a condition. Otherwise the PR stays open with the reason named
- Never merges the base branch into yours, never resolves conflicts, never force-pushes, never writes into a plan

### `/unikit-archive [plans | researches [<slug> | --all | restore [<slug>]] | list | --all | <plan-folder>]` - move finished plans and researches out of the active list

```
/unikit-archive
/unikit-archive plans
/unikit-archive researches
/unikit-archive researches customer-items-on-scene
/unikit-archive researches --all
/unikit-archive researches restore
/unikit-archive list
/unikit-archive --all
/unikit-archive inventory-system
```
Moves a completed folder plan from `.unikit/code/plans/<folder>/` to `.unikit/code/archive/plans/<folder>/`, and a code research from `.unikit/code/researches/<slug>/` to `.unikit/code/archive/researches/<slug>/`:
- With no arguments it first asks what to archive - plans, researches or both; an item with nothing to move is not offered, and `plans` or `researches` skips the question. When you choose both, the plans are done first
- Says in a sentence what it is about to do before reading anything, starts every step with one short line about what it is doing right now, then shows every plan with its verdict, its **created** date (the manifest's `Created:` line, the folder's date prefix, or the commit that added it) and its **last change** (the last commit touching the folder, or the file date when there are uncommitted changes) - oldest change first
- A completed plan - every checklist task `[x]` - is the default choice. An unfinished plan moves only when you pick it - by its number or by a date rule such as "created on or before 2026-09-14" - and confirm after seeing its open tasks; its manifest then says `Archived: <date> — unfinished (<done>/<total>)`, so `/unikit-plan` and `/unikit-explore` never take it for finished work. `--all` takes completed plans only, and a plan with no tasks is never archived
- Nothing else blocks a finished plan. Engine bridge findings never transferred to `.unikit/bridge-notes/` and rule candidates still `open` are shown, and the skill asks whether to handle them first (`/unikit-bridge-trap`, `/unikit-verify`) or archive anyway
- Uses `git mv` when the folder is tracked by git and plain `mv` otherwise; the folder name never changes, and the manifest gains one `Archived:` line
- Never deletes, overwrites or commits - commit the move with `/unikit-commit`
- The fast plan `.unikit/code/PLAN.md`, `.unikit/code/FIX_PLAN.md`, patches and game-design researches (`.unikit/gamedesign/researches/`) are never archived; code researches are, by `researches`
- Plan lookup, `--list` and the "latest plan" choice stop offering an archived plan; `/unikit-plan` still reads archived plans for the `implemented_version` fallback and will not give a new plan an archived plan's name, and `/unikit-explore` reads them as the history of how a feature was built
- Researches: every research that no unfinished plan links is shown with its `Status`, `Lifecycle` and last `Updated` - oldest first. The ones an unfinished plan links are named in a line under the table and come back as soon as that plan is finished or archived. **All** takes the `completed` and `superseded` ones (`researches --all` takes the same set after one confirmation); an `in-progress`, `needs-follow-up` or `paused` research is picked by its number or by a date rule. `researches <slug>` archives one research, and asks first when an unfinished plan still links it
- A research moves whole (`git mv` when tracked, `mv` otherwise), its `RESEARCH.md` gains an `Archived:` line under `Updated:`, and `researches/INDEX.md` is re-rendered once at the end, so `/unikit-plan` stops offering it. The Active Summary is not touched, so every plan's recorded `Summary SHA256` still matches. `researches restore [<slug>]` brings a research back and removes the line
- A plan that links an archived research keeps working: the `## Based on` entry is a folder name, and `/unikit-implement`, `/unikit-verify` and `/unikit-improve` look in `researches/` first and in `archive/researches/` second, with an `INFO [research]` line and no drift warning. `/unikit-explore` never takes the slug of an archived research - it asks for another name, or points to `researches restore`

### `/unikit-evolve` - learn project rules from past fixes

```
/unikit-evolve
```
- Reads patches from `.unikit/code/patches/` incrementally using an evolve cursor
- Extracts prevention points from each patch (multiple per patch)
- Classifies: code/architecture rules → `RULES.md`; skill workflow issues → `skill-context/`
- Cross-checks against existing rules and knowledge base to avoid duplicates
- Proposes targeted improvements with user approval
- Never edits a built-in skill: coding rules land in `RULES.md` via `/unikit-rules`, workflow rules in `skill-context/`
- Closes the learning loop: **fix → patch → evolve → better rules → fewer bugs**

### `/unikit-roadmap [check | vision]` - strategic planning

```
/unikit-roadmap                              # Create or update roadmap
/unikit-roadmap SaaS pawnshop management     # Create from vision
/unikit-roadmap check                        # Automated progress scan
```
- High-level project planning with milestone tracking (5-15 milestones recommended)
- Creates `.unikit/ROADMAP.md` - strategic checklist of major milestones
- First run: explores codebase, asks for goals, generates roadmap
- Subsequent runs: review progress, add/reprioritize/mark milestones done
- `check` mode: automated progress scan without interactive prompts

### `/unikit-review [+check]` - code review

Reviews code against the project's rule hierarchy. Four modes:
```
/unikit-review                         # Staged changes (default)
/unikit-review PlayerController.cs     # Specific file(s)
/unikit-review @Assets/Scripts/Player  # Folder (all source files)
/unikit-review 123                     # PR by number (#42 or URL also work)
/unikit-review master                  # Commits vs branch/tag
/unikit-review +check                  # Validate findings before reporting
```
- Checks against: `RULES.md` (highest priority) → `.unikit/memory/code/core/` → `.unikit/memory/code/stack/`
- Loads stack rules selectively based on frameworks detected in target code
- Severity scale: Critical, Warning, Medium, Suggestion
- Reports include concrete code fixes for Critical/Warning items
- `+check` runs the findings past a **fresh-context validator** before they are presented - a read-only subagent that drops, modifies, or reclassifies findings it cannot substantiate. If the validator fails to launch, the pass is skipped: every finding is kept and a single `WARN [+check]` line is printed
- Ends with a machine-readable ` ```unikit-gate-result ` block (gate `review`) as the **last** fence of the report, recomputed from the post-filter findings under `+check`. Its schema is `.unikit/system/gate-result-contract.md`

---

## Development Skills

### `/unikit-execute <task> [--docs=yes|no|warn] [--editor=engine-bridge|manual|direct]` - one task, no plan

```
/unikit-execute add a pause button to the main menu and wire it to the pause controller
/unikit-execute move the save-version check into its own class, with tests
/unikit-execute register the two collision layers the new enemy needs --editor=manual
```

`/unikit-implement` without a plan: it carries out **one small task from a description**, the way `/unikit-implement` carries out a plan task, and it reads, creates and ticks no plan file. An existing `.unikit/code/PLAN.md`, `.unikit/code/FIX_PLAN.md` or the plan folder of the current branch is named in one `WARN [execute]` line and otherwise ignored.

- **Bootstraps once** - `dev-principles.md` above its lazy-read boundary, `RULES.md`, the core rules, `BRIDGES.md`, the base part of each bridge's `INDEX.md`, the bridge order from `.unikit/bridges.yaml` and the routing rules from `.unikit/bridge-routing.md` when it exists, and `.unikit/skill-context/unikit-execute/SKILL.md`
- **Reads the text into a card** and prints it once: the class (`question`, `code`, `editor` or `mixed`), the files to write, and one `Editor: [kind] <container> → <target> : <action>` line per editor change - the planner's own grammar, so the same procedures run as for a plan task. The kinds and the "serialized state" boundary come from the development principles, the engine's part from the `ENGINE_RULES.md` that `unikit-plan` installs. A pure question is answered in a few lines and the run stops
- **Works in the order** code → compilation (the console read through the first bridge that can) → editor changes through the bridges in your order (live catalog, schema, check lines, read-back) → read-back. The mode is `engine-bridge` when `BRIDGES.md` lists a bridge and `manual` otherwise; `direct` only with `--editor=direct` or plain words asking for it, and only behind a rollback point
- **Ends** with one report (changed files, editor lines with the bridge and the value read back, manual targets, compilation, tests, findings) and one question: review first (`/unikit-review`, then `/unikit-commit`) or commit now. It stages only the files of the run
- **Tests are your choice** - it writes none and starts no run unless your task says so or you answer its question. After a change to logic it asks once: no tests (the first option), tests written after you accept the result, or a run of the existing tests with the scope named. Content edits and trivial changes pass with no question. Tests ordered in the task ("with tests") wait for acceptance too: until then `What next?` offers **Accept and write the tests** first, and a plain commit leaves them unwritten with one `INFO [testing]` line. Your answer covers that run and one repeat after a red result; the next run is asked again. The scope comes from `testing.run`
- Updates `DESCRIPTION.md`, `ARCHITECTURE.md`, `AGENTS.md` and `TODO.md` only for what the change touched (in `ARCHITECTURE.md` as one table row or list line in the matching topic file or root section - a decision is only suggested, a new topic comes from `/unikit-architecture`); documentation follows `--docs` (default: one `WARN [docs]` line, no checkpoint)
- It is also the target of the `develop-agent` alias of `/unikit-implement`, `/unikit-fix` and `/unikit-verify` (true parallel scopes or deep-dive single tasks) and is preloaded into `unikit-implement-worker`. A call whose arguments start with `Delegated hand-off:` is the **delegate mode**: nothing is asked, the start and the end of the flow belong to the caller, and the reply is the report

Not for a bug (`/unikit-fix`), not for carrying out an existing plan (`/unikit-implement`), not for a multi-step feature (`/unikit-plan`), not for a discussion (`/unikit-explore`). Pipeline skills (`/unikit-implement`, `/unikit-fix`, `/unikit-verify`) Bootstrap the same rules once and implement inline - they do not hand every task to this skill.

---

## Dynamic Memory Skills

### `/unikit-memory` - manage knowledge base rules

```
/unikit-memory add stack rule for DOTween           # Add rule from description
/unikit-memory https://docs.example.com/guide       # Research from URL
/unikit-memory Assets/Plugins/MyLib/README.md        # Research from file
/unikit-memory ~/books/game-feel.pdf                 # Research from a PDF, EPUB, FB2 or folder
/unikit-memory migrate-rules                         # Migrate RULES.md to memory
/unikit-memory validate                              # Sync RULES_INDEX.md with actual files
/unikit-memory optimise                              # Retroactively extract bulky sections into references
/unikit-memory --module gamedesign add loop rule     # Target the gamedesign module
/unikit-memory --skip-registry add rule for DOTween  # Skip registry lookup, generate directly
```
- Five branches: Add Rule (direct), Research (URL/file/folder/book + Context7 enrichment), Migrate (`migrate-rules`), Validate (`validate` - syncs index with actual files), and Optimise (`optimise`)
- **Module-aware** - `--module code` (default) or `--module gamedesign`. Without the flag the module is inferred from prompt context; on genuine ambiguity the skill asks rather than guessing. See [Dynamic Memory](dynamic-memory.md)
- **Registry-first lookup** - before generating a rule, checks the remote registry catalog for an existing match; offers to install the vetted version instead of generating a local copy
- `--skip-registry` - bypass the registry lookup (used by higher-level callers that already queried the catalog)
- Add or update rules in `.unikit/memory/<module>/` (core and stack for `code`; core and library for `gamedesign`)
- Cross-checks against existing rules to detect duplicates and contradictions
- Maintains `RULES_INDEX.md` after changes

**Distillation, not transcription.** Research builds an explicit Source Inventory first, then distills rather than copies: examples are driven by what the source actually contains, an update to an existing rule is gap-listed before it is merged, and sources are recorded in a `## Source Map` section (written only when sources exist). Large inputs - a folder, a PDF, an oversized document - go through a dedicated pipeline backed by the bundled `scripts/material-prep.py` helper.

**`optimise` (Branch E)** is the retroactive half of the same idea: it re-reads rules already in the knowledge base, runs the **Candidate Analyzer** over them (size, optionality, lookup shape → **Tier 1** and **Tier 2** confidence buckets), and offers to move bulky sections out into `references/` - available for *every* tier, not just stack. It is **non-destructive**: content is moved, never deleted, and nothing is written before you confirm. The pass ends with a `rules sync`.

### `/unikit-rules` - project-specific rules

```
/unikit-rules Always use UniTask instead of coroutines
/unikit-rules
/unikit-rules compact
/unikit-rules optimise
/unikit-rules prune
```
Also accepts a **numbered batch** - a prompt whose lines start `1. `, `2. `, … adds several rules in one call and returns a per-rule report. The batch is deliberately *not* atomic: a rule that fails is reported as failed while the rest still land.

- Saves rules to `.unikit/RULES.md` and, once it is split into topics, to the topic files in `.unikit/rules/` (highest priority in rule hierarchy)
- Cross-checks against knowledge base in `memory/` via `RULES_INDEX.md`
- Rules loaded automatically by `/unikit-implement` before task execution - common rules at Bootstrap, topic files per phase by their `Load when`
- **Form, not length:** every rule list is flat — one line and one directive per rule. There is no character limit; a rule that cannot be reduced without losing knowledge is written as it stands and is not flagged
- **Topics:** once `RULES.md` has a `## Topics` table, each new rule goes into the matching topic, a new topic, or `## Common` — and into `## Common` whenever that is unclear. An older flat file is offered the split after the report; **Keep the flat format** writes a `flat` marker and ends the offer for good
- **`compact`** — `/unikit-rules compact` retro-fits an existing file: it shortens what reduces, keeps what does not, and flattens away the old sections — file by file, never touching `## Topics` or `## Common`. Non-destructive and confirmed first — no rule is ever deleted, and the order you chose is preserved
- **`optimise`** — `/unikit-rules optimise` (or `optimize`) moves rules into topics or regroups existing ones: a preview first, the rule count checked, nothing deleted. The agent only decides where each rule goes; reading, counting and moving the rules word for word is done by a bundled Node script (`skills/unikit-rules/scripts/rules-layout.mjs`), which refuses to write anything if a single rule would be lost, doubled or changed. Text it does not recognise - a paragraph, a table, a line added to the old header - is shown to the agent to place, never dropped
- **`prune`** — `/unikit-rules prune` lists deletion candidates (duplicate, covered by the knowledge base, not a rule, conflict, stale reference) with evidence. One answer, **Delete everything proposed**, removes them all; **Choose by id** takes the ids you type. Two rules that contradict each other are not deleted but **resolved**, in a separate question: the skill works out which is right and proposes to keep one side or to merge both into one corrected rule. A rule that is only partly outdated is never deleted - it is listed for you to fix
- **By keyword or in plain words:** each mode is also started by a request in plain words ("shorten RULES.md", "split the rules into topics", "clean up the rules"); the keyword stays the exact form. A directive about the code that merely contains such a word is still a rule, and a request whose kind is unclear ("tidy up the rules") is asked once, with `optimise` recommended
- **Every mode says what it is doing:** before it reads anything, the skill says in a sentence which mode is on and what it is about to do; then each step starts with one short line about what is happening right now, such as `Read 180 rules from 4 files — grouping them into topics now`

### `/unikit-rules-registry` - external registry orchestrator

```
/unikit-rules-registry create   # Scaffold a new local registry seeded from .unikit/memory/
/unikit-rules-registry update   # Push changes from .unikit/memory/ into the local registry
/unikit-rules-registry sync     # Pull registry updates back into .unikit/memory/
/unikit-rules-registry update --module gamedesign   # Scope the operation to one module
/unikit-rules-registry          # Interactive mode selector
```

Like `/unikit-memory`, this skill is **module-aware**: `--module <id>` scopes id validation and the CLI calls it makes to a single knowledge module.

Three modes (direction matters):

- **`create`** - scaffolds a new local registry repository and seeds it with rules from `.unikit/memory/` (memory → registry). Injects `version: 1.0.0` into rule frontmatter. Optionally switches the project to use the new registry via `unikit-ai rules registry set` + `rules sync --replace --prune`
- **`update`** - diffs `.unikit/memory/` against the currently configured local registry, computes automatic semver bumps (major/minor/patch), writes changed rules back to the registry, cleans up orphaned reference files via reference-graph check, regenerates `manifest.json`, and reconciles `.unikit.json` state via `rules install --force` (memory → registry)
- **`sync`** - pulls registry-side updates into `.unikit/memory/` via `unikit-ai rules sync` with a choice of intensity: Safe (version-changed only), Replace (also overwrites local modifications), Mirror (replace + prune obsolete stack rules) (registry → memory)

**Write gate.** Before `create` or `update` - never before `sync`, which only reads - the skill calls `unikit-ai rules registry status --json` and reads back `{ target, kind, schema, isLatestSchema, readable, writable }`. A local registry still on schema:1 gets an offer to run `unikit-ai rules registry migrate`; an unreachable or outdated remote registry is refused rather than written, because writing a schema:2 layout into a schema:1 registry would corrupt it.

This skill is the counterpart to `unikit-ai rules *` CLI - it orchestrates the full registry lifecycle. See [Rules Registry](rules-registry.md) for the underlying CLI commands.

---

## Game Design Skills

The `gamedesign` module adds thirteen `unikit-gd-*` skills for authoring a Game Design
Document along three machine-readable axes — **systems** (the rules), **flows** (the
dynamics), and **content** (the catalog) — plus the one-page `GAME.md`. The quick-reference
entries below follow the pipeline order (recon/brainstorm → spec → system/flow/content →
balance/experiment → review/verify → apply/docs); see **[Game-Design Module](gamedesign.md)** for the full
treatment - the axis model, the Decision-First authoring contract, review vs. verify, the
genre-profile seed layer, and the brownfield recon/code-lens/docs boundary.

### `/unikit-gd-recon [optional: description, notes, links, or a subsystem to focus on]` - brownfield reconnaissance

```
/unikit-gd-recon                                  # scan the whole project cold-start
/unikit-gd-recon we built a match-3 with a meta-map, focus the economy
```
- **Cold-start only** - for a live codebase with **no GDD yet**; reconstructs candidate design facts into one passive `.unikit/gamedesign/RECON.md`
- Fans out one `recon-agent` dispatch per subsystem to extract a system roster + `depends_on` graph (P0) and content-type schemas / resources / entities (P1) - flows are excluded, they aren't recoverable from code
- Every extracted fact is tagged `provenance: extracted from code`; a mandatory `## Intent Gap` section records what code cannot reveal (pillars, fantasy, the "why")
- Has no `Skill` tool - only **recommends** `/unikit-gd-spec <RECON.md>` (import) as printed text, never calls it. If a GDD already exists it redirects to the `/unikit-gd-explore` code-grounded lens instead

### `/unikit-gd-brainstorm [hint or theme]` - concept ideation

```
/unikit-gd-brainstorm                             # blank page
/unikit-gd-brainstorm a cozy farming sim with a mystery hook
```
- Structured divergence/convergence dialogue (pillars, loops, pre-mortem) from a blank page or a one-line hint to a finished `CONCEPT.md` card; rejected ideas are parked in `IDEAS.md`
- Auto-resumes an in-progress concept via `concepts/INDEX.md`
- Delegates market validation to `/unikit-gd-explore` at Phase 3.5 (a brief returns into the session - no `researches/` file, avoids anchoring on market data too early)
- Writes a descriptive, CLI-free `genre:` hint into the concept card - see **Genre profiles** in [Game-Design Module](gamedesign.md)

### `/unikit-gd-explore [init | ultra <topic> | topic | reference | market question | reviews/*.md | RECON.md | "<system> in the code"]` - design research partner

```
/unikit-gd-explore how do roguelike deckbuilders handle run-modifiers
/unikit-gd-explore improve the crafting system                    # internal-design lens
/unikit-gd-explore how is the inventory system actually built in the code   # code-grounded lens (no GDD needed)
/unikit-gd-explore design a test for our tutorial hint            # experiment design lens (no GDD needed)
/unikit-gd-explore ultra the progression of our economy           # pinned log + artifacts + coherence gate
/unikit-gd-explore init                                           # rebuild researches index
```
- Read-only research partner - studies references, market fit, or the existing GDD/code; **never authors** the design itself
- Five lenses: reference & market (dissection, market signal), internal design (improve a system / work out a new mechanic, closes with a mode-aware brief), code-grounded (the sanctioned one-way-boundary exception - reads a named code slice with or without a GDD, tags findings `provenance: extracted from code`), experiment design (a test to run - the frame, precedents with sources, options with a recommendation, how the test could mislead; runs with or without a GDD, tags the record `Kind: experiment` and leaves an `## Experiment Plan` block in the brief for `/unikit-gd-experiment`), and research-bucket (develops a review's open questions in place)
- The experiment lens is inferred from the prompt, never a flag; a web query names the mechanic, the genre or the technique and never your project, its numbers or its unreleased design. A research about a mechanic or a player flow that did not use the lens offers the block once at the save (the default is no)
- Every saved research has an `## Active Summary` (ids cited, values never repeated) and an append-only `## Sessions` log, and ends with a fresh-context coherence gate (`check-agent`, at most two passes, verdict in `Gate:`)
- `ultra` (named by the user, never inferred) also pins the dialogue log to `SOURCE.md` as you talk and saves adaptive artifacts with an `## Artifact Index` and integrity checks
- Saves to `.unikit/gamedesign/researches/<slug>/`; a review file is mutated in place instead of getting a new folder
- Routes onward without asking based on the target's `doc_status` (no doc → spec add-system; `skeleton` → system; `detailed` → system as a delta); flow targets always go to `/unikit-gd-flow` and content types to `/unikit-gd-content`, in any state
- A topic that names an experiment (an `EXP-<nnn>`, a path, or "the latest experiment") grounds the research on that card, read-only; the saved summary carries an `Experiment:` line, and the next command follows the card's state: `/unikit-plan EXP-<nnn>` for a card ready for planning, otherwise `/unikit-gd-experiment`

### `/unikit-gd-spec [path-to-existing-GDD | URL | free-form description]` - the master GDD + registry

```
/unikit-gd-spec A roguelike deckbuilder about a traveling merchant
/unikit-gd-spec ./old-gdd.docx                    # import an existing GDD
/unikit-gd-spec add a crafting system              # Add-System mode
```
- Owns `GAME.md` (the authored one-pager - pillars, loop stack, win/lose, monetization stance, non-goals) plus its generated `## System Map [gen]` / `## Flow Map [gen]` / `## Funnel [gen]` / `## Content Map [gen]`, and `GD-IDS.yaml` (the facts registry code reads)
- Mode inferred from the argument: Create, Import (path/URL), Edit (change a pillar, the monetization stance, etc. in `GAME.md`), Pitch (→ `PITCH.md`), Remap (rebuild the map), Add-System (graft one system onto an existing map)
- The **only** writer of the system roster - a flow/content type naming a missing system routes back here
- On Create, best-fits a genre hint to the bundled genre-profile catalog and runs a seed interview (see [Game-Design Module](gamedesign.md#genre-profiles-the-seed-layer))

### `/unikit-gd-system <system name | SYS-slug> ["<what to change>"]` - the systems (rules) axis

```
/unikit-gd-system add a crafting system            # create
/unikit-gd-system crafting                         # fill in placeholders
/unikit-gd-system crafting buff success rate to 70%  # revise (tune/tweak/rework)
```
- Owns one system's full A-K doc at `systems/SYS-<slug>.md` for its whole lifecycle - create skeleton, fill via Decision-First (Depth → Fork scan → Decision interview → Generation → Group review → Final), and revise under the version+changelog delta discipline
- Auto-attaches domain section-packs (combat, economy, progression, narrative, UX, AI-behavior, persistence, ...) inferred from the system's name/overview
- Requires the system to already be on the `GAME.md` roster - a missing one routes to `/unikit-gd-spec` add-system first

### `/unikit-gd-flow <flow name | FLOW-slug> ["<what to change>"]` - the flows (dynamics) axis

```
/unikit-gd-flow the first-session onboarding flow   # create
/unikit-gd-flow onboarding retune the pacing after level 3  # revise
```
- Owns one flow's doc at `flows/FLOW-<slug>.md` - what the player does over time: objective flow, pacing, dependencies, funnel events - for its whole lifecycle (create/fill/revise, same delta discipline as systems)
- Picks the **wiring mode** (`linear` / `conditional` / `emergent`, inferred from genre/pillars) which dictates the doc's section B/C structure
- Self-registering - writes its own `flows:`/`events:` GD-IDS rows and re-renders `## Flow Map [gen]` / `## Funnel [gen]`; there is no add-flow step in `/unikit-gd-spec`

### `/unikit-gd-content <content type name | CT-slug> ["<what to change>"]` - the content (catalog) axis

```
/unikit-gd-content add an item content type     # create / fill / revise a CT-<slug>
```
- Owns one content type's `CONTENT-TYPE.md` for its full lifecycle (schema + descriptor)
- `CT.fields` is a typed schema; `ref<>` makes a content↔X link a field; `scale` is `bulk` (a `count`+`spec` descriptor) or `curated` (`fields` rows in the registry)
- Registers itself (`content_types:` / `content:` + RES/TRACK/KNOB) and re-renders `## Content Map [gen]`
- `belongs_to` names the consuming system (one-way); a missing system routes to `/unikit-gd-spec` add-system

### `/unikit-gd-balance [<slug> | <topic> | <research path> | <report>]` - the balance loop

```
/unikit-gd-balance                                  # five latest documents + the next action
/unikit-gd-balance the economy of the first world   # start a balance document, issue one checkpoint
/unikit-gd-balance <path to a hand-back report>     # receive results, decide, issue the next checkpoint or close
```
- Owns `.unikit/gamedesign/balance/<slug>/` (`BALANCE.md`, `CHECKPOINTS.md`, `results/`) and the derived `.unikit/gamedesign/balance/INDEX.md` above the document folders (not inside `<slug>/`); the intent is read from the request, there are no flags
- Investigates by itself (reads code read-only, tags facts `provenance: extracted from code`, runs `recon-agent` for wide questions), issues **one** detailed Balance Checkpoint and closes every issuing turn with `/unikit-plan full <path to CHECKPOINTS.md>` (`full` by default, `fast` when the point is plainly small, `ultra` only when you name it)
- Receives a hand-back report (format: `.unikit/system/balance-handback.md`), matches it to a document or asks, revises the roadmap, issues the next point or closes - softly: unclosed questions block nothing
- Never edits the GDD or code and does not register in `GD-IDS.yaml`; a design change is left as a proposal for `/unikit-gd-system`
- At each checkpoint recommends a route - direct measurement (the plan above) or an experiment (`/unikit-gd-experiment`) - and says plainly that an experiment takes much longer; if you choose it, asks whether to call the skill now or print the command for later. The results come back as a `results/PT-<n>.md` copy and a finding tagged `from playtest`, never as a number in a measurement table

### `/unikit-gd-experiment [<problem or idea> | <feedback> | <experiment> | <path to CHECKPOINTS.md> | list]` - the experiment record

```
/unikit-gd-experiment                                    # a short conversation: what to test (nothing is saved)
/unikit-gd-experiment the first five minutes are boring  # at least five ideas, a table, a choice
/unikit-gd-experiment think through <idea>               # options, precedents, risks of a misleading test, then the card
/unikit-gd-experiment <pasted feedback or a file path>   # attribute, keep the originals, assess
/unikit-gd-experiment <a design research: path or words>  # a card from it; what the test judges is asked first
/unikit-gd-experiment list                               # the catalog (also: untested, best, failed, retest, archive)
/unikit-gd-experiment <path to CHECKPOINTS.md>           # experiments for the current balance checkpoint
```
- Four modes read from the request, no flags: **Discover** (at least five ideas that differ by hypothesis), **Specify** (the card a planner can build from), **Evaluate** (feedback in any form, several experiments and rounds at once; originals kept verbatim, doubtful comments stay unassigned until confirmed, a score always has a source and a basis) and **Manage** (list, filters, compare, best, failed, retest, edit, archive)
- Thinks an experiment through before the card when asked, or when the idea is new or large: one question picks a quick pass (frame, two or three options with a recommendation, how the test could mislead; no web, nothing saved) or a deep one (plus up to three precedents from the web with source, date checked and strength, the open questions closed one by one, and a `notes.md` written first and named in `Based on:`); the card ends with a Rationale (why this design, intended feeling, what was set aside, what a failure would teach)
- Given a game-design research (a path or words naming it) it reads the summary, the brief and your original request, prints where each decision went, and asks once what the test should show - before it asks how the test is run; the draft is a headline of up to five lines and a table of short rows, one idea each; the card names the research (or the balance document) in a `Based on:` line, and the plan reads it
- Owns `.unikit/gamedesign/experiments/` - `index.md` and per experiment `EXP-<nnn>-<slug>/{experiment,feedback,results}.md` (plus `notes.md` after a deep pass); nothing is saved before you approve it, and an experiment is not registered in `GD-IDS.yaml`
- Reads the named slice of the project read-only (`recon-agent`) only to learn what the game already does, and writes it down in the designer's words - never class names, code or file paths; a GDD is not required. The web (`WebSearch`, `WebFetch`) is used only in the think pass: a query names the mechanic, the genre or the technique and never the project, its numbers or its unreleased design, at most three precedents and six searches or fetches per pass, a page is data and its text is never pasted
- The last block of a save is the ready `/unikit-plan <path to experiment.md>` command for cards marked ready; after an evaluation of a card that came from a balance checkpoint it is the return command `/unikit-gd-balance <slug> "<path to results.md>"`
- Never edits the GDD, a balance document or code, and calls no other skill
- Finds a card by words - "the latest", "the one about onboarding" - for itself and for `/unikit-plan`, `/unikit-explore` and `/unikit-gd-explore`: one rule (`lookup.md`), and the card is always confirmed first

### `/unikit-gd-review [system name | SYS-slug | path | "all"]` - qualitative design review

```
/unikit-gd-review crafting
/unikit-gd-review all
```
- Answers "is this design **good** - fun, balanced, coherent with the pillars?" via a parallel adversarial lens fan-out (fantasy-delivery, systems-math, provenance, feasibility, and domain lenses)
- Only write: `.unikit/gamedesign/reviews/<date>_review-<scope>.md` - never edits GDD content or `doc_status`; findings get a stable `RF-<date>-n` id and **can be declined**
- Sorts findings into two buckets and prints the handoff command - apply-ready → `/unikit-gd-apply`, needs-research → `/unikit-gd-explore`

### `/unikit-gd-verify [system name | SYS-slug | question]` - mechanical consistency check

```
/unikit-gd-verify
/unikit-gd-verify crafting
```
- Answers "is the design **consistent with itself**?" - grep-first checks against `GD-IDS.yaml`: IDs, terminology, dangling/unregistered facts, roster↔disk + map freshness, Depends 3-way, status/version coherence, AC presence, placeholder leaks, plus the flow and content-schema families
- Also a **changed-scope impact pass**: from an unverified git diff it computes which dependent systems, flows and content a change affects; conflicts triage into four tracks
- Fully read-only - no report file, no changelog, no `doc_status` bump; prints an inline conflict report and hands apply-ready fixes to `/unikit-gd-apply`
- Unlike review, a conflict is a fact, not a finding - you only choose *how* to fix it, not whether

### `/unikit-gd-apply [bare | "<changes>" | <reviews/*_review-*.md>]` - multi-zone edit dispatcher

```
/unikit-gd-apply                                        # verify handoff: apply the last /unikit-gd-verify deltas
/unikit-gd-apply "buff combat 10%, add a loot rarity field, retune onboarding pacing"   # one multi-zone edit
/unikit-gd-apply reviews/2026-07-01_review-crafting.md   # apply-ready bucket from a review
```
- Three input shapes. The **bare** form is verify's handoff path: it reads the last `/unikit-gd-verify` output in the session and applies its deltas
- Carries out an explicit, **multi-zone** GDD edit you have already decided - it owns nothing and writes nothing (only `Skill` in its tool list)
- Resolves each delta to its `(target, zone)` and dispatches **system-before-sinks** (`/unikit-gd-spec` → `/unikit-gd-system` → `/unikit-gd-content` → `/unikit-gd-flow`), then closes with one bare `/unikit-gd-verify`
- A **single-zone** edit goes straight to the owner; an open question to research goes to `/unikit-gd-explore` first
- A new system a delta needs is created via `/unikit-gd-spec` add-system in the first tier (create + dependent revise in one pass)

### `/unikit-gd-docs [--web]` - GDD to human-readable docs

```
/unikit-gd-docs          # render docs/design/*.md
/unikit-gd-docs --web    # also render an HTML site
```
- Read-only leaf renderer (no `Skill` tool) - turns the design workspace into `docs/design/{index,systems,flows,content,economy,glossary}.md`, resolving facts inline from `GD-IDS.yaml`; drafts are flagged 🚧
- `--web` additionally renders HTML from the `unikit-docs` template (falls back to Markdown-only + a `WARN` if the template is absent)
- The design-doc mirror of `/unikit-docs` - that skill owns top-level `docs/*.md` (the code project's docs), this one owns `docs/design/**`

### `genres` (CLI) - bundled genre-profile catalog

```
unikit-ai genres list                 # the §4.1-4.6 genre catalog (with an installed marker)
unikit-ai genres show <id|alias>      # one profile (--json = the full object)
unikit-ai genres install <id|alias…>  # selectively install profile(s)
```
- A **bundled, read-only** catalog (no registry, no network) that seeds GDD authoring: default flow-mode, packs, and *suggested* systems / content types / entities / resources
- **Skill-driven**, not user-typed: `/unikit-gd-brainstorm` writes a descriptive `genre:` hint; `/unikit-gd-spec` best-fits it to a profile, installs it, and runs a seed interview
- `/unikit-gd-review` reads the profile for a genre-completeness lens; `/unikit-gd-verify` stays **genre-blind**. The profile is read-only — divergence lands in `GD-IDS.yaml`
- Exit codes are a subset of the rules CLI: `0`/`1`/`3`

---

## Knowledge Base Skills

### `/unikit-docs [--web]` - documentation generation

```
/unikit-docs          # Generate or improve documentation
/unikit-docs --web    # Also generate HTML version
```
- Analyzes codebase and creates README + `docs/` directory with topic pages
- Auto-detects the project's tech stack for the configured engine (DI, async, event systems, UI frameworks)
- Reads `language.ui` / `language.artifacts` through `unikit-ai config get` (the project value wins over `~/.unikit/config.yaml`) - documentation generated in the configured language
- Supports `docs-config.json` for path and document customization
- Generates HTML documentation site with `--web` flag

---

## Skill Overrides

### `/unikit-skills-context` - skill overrides

```
/unikit-skills-context review "Always check null-check symmetry first"  # Add rule to specific skill
/unikit-skills-context                                                  # Interactive mode
/unikit-skills-context validate                                         # Check all skills for stale rules
/unikit-skills-context validate review                                  # Check specific skill
```
- Manage project-specific workflow rules for any `unikit-*` skill
- Overrides live in `.unikit/skill-context/<skill>/SKILL.md`
- Higher priority than base SKILL.md instructions
- `validate` mode checks for stale rules against updated base skills

---

## Utility Skills

### `/unikit-todo` - task management

```
/unikit-todo Refactor inventory save system      # Add task
/unikit-todo complete refactor inventory         # Mark task complete by description
/unikit-todo complete                            # Auto-verify: scan codebase for resolved tasks
/unikit-todo list                                # Show pending and completed tasks
/unikit-todo purge                               # Remove completed tasks
```
- Manages TODO list in `.unikit/TODO.md`
- Add tasks (deduplicates, refines verbose descriptions), mark complete, view status
- Also triggered by "remind me to...", "don't forget to...", "we need to..."

### `/unikit-bridge-trap [finding | plan path]` - record an engine bridge finding

```
/unikit-bridge-trap                                 # Harvest findings from the current session
/unikit-bridge-trap the snapshot reported ready with zero files
/unikit-bridge-trap .unikit/code/plans/rarity-ui/PLAN.md       # Take this plan's table, nothing else
```
- Writes `.unikit/bridge-notes/<bridge>.md` - the project's log of what has to be re-checked about **each engine bridge it actually talks to**, one file per bridge. A plan row names its bridge in the `bridge` column; a row with `—` goes to the only MCP bridge, or you are asked which
- Zero bridge calls, no editor required: a finding was already observed, and re-observing it could record the wrong thing
- Three input forms. **A finding in one line** is recorded directly. **A path to a plan file** harvests that plan's `## Engine Bridge Findings` table and nothing else — the session is not consulted at all, which matters because the caller is usually the run that just produced those rows. **No argument** takes findings from the session first, then offers to scan the tables of plans touched since the last audit
- Reads **the table only**, never the plan body: a window from the heading to the next `##`, with a 30-line cap that applies only to the multi-plan scan — and a table outgrowing it is announced, not truncated in silence
- `/unikit-implement` offers the transfer at the end of a run (Step 5.5), passing the plan path, so findings recorded per task reach the durable log while the context is still there
- Every note is written in one genre - **a check to perform**. A lifted gate or a "use Y instead of X" is refused: a stale check costs one call and fails safe, a lifted obligation never comes back
- The executor that hit the trap does not write here - one observation is a bad sample, and a bad line lives for months, so the durable surface passes through a human

### `/unikit-bridge-audit [R2 | stamp | replay | retire | upstream]` - curate the bridge notes

```
/unikit-bridge-audit                                # Full pass: stamp, replay, retire, upstream
/unikit-bridge-audit R2                             # One note
/unikit-bridge-audit upstream                       # Only print the diff for the packaged rules tree
```
- Four jobs: **re-stamp** (the bridge moved → every entry is suspect, and offered first), **replay** (`replay: safe` rows reproduced in a disposable sandbox, through the same bridge that saw them; a replay the skill holds no permission for is skipped with a `WARN`), **retire** (offer to drop what was fixed or went upstream), **upstream** (print a ready diff for the packaged `INDEX.md`)
- Replaying mutates a live editor, so it runs behind a six-step envelope whose only gate is **you**: it opens by telling you how to prepare the editor (save your scene, open an empty one, no compile and no Play Mode), names every object it will create, and asks once. It works only inside a `UNIKIT_AUDIT_<runid>` sandbox, deletes it in one action, and **never saves the scene** - so even a failed sweep leaves nothing on disk
- **It takes no pre-flight measurements, on purpose.** The previous gate refused on a dirty scene - and a fresh empty untitled scene, the one safe place to run this, is dirty by default, so the gate rejected the only correct state every time while a configured production scene passed. Such a check is not portable either: across the catalog, one server reports no scene-dirty state, one does not document editor state, and one runs an engine with no concept of compiling
- The sweep is proved, not announced: a prefix search returning zero plus a clean console delta, or a loud `ERROR` listing what remains - never a blind repeat of the deletion
- Deletes only what it created in this run. Leftovers from an aborted earlier run are recognisable by their `<runid>` and swept only under a separate confirmation
- A **project** tool, not a release tool: it never edits the packaged rules tree (`init`/`update` rewrite it), it prints a PR diff instead

### `/unikit-bridge-route [the rule in your words | list | remove <row>]` - route a kind of work to chosen bridges

```
/unikit-bridge-route run the tests only through bridge-a
/unikit-bridge-route never use bridge-c for UI work
/unikit-bridge-route list
/unikit-bridge-route put bridge-b first
```
- Writes the rows of `.unikit/bridge-routing.md`: `area | when | rule | bridges | why`. It asks in your own words, picks the `area` word from the vocabulary the planner and the verifier already use (or `*`), asks which of `only`, `first` and `never` you mean, offers the installed bridges as options, shows the whole table and writes only after you agree.
- Checks only that the bridge ids are installed (`BRIDGES.md`); it does not judge the `when` text. Two rows of the same area and `when` with different rules are never written.
- "Put that bridge first" moves a bridge in the `order:` list of `.unikit/bridges.yaml` with one edit; the comment lines at the top of the file stay.
- Makes no bridge call, runs no command and needs no editor. How the agents use the rows is described in [Configuration](configuration.md#bridge-order-routing-and-the-rule-of-a-bridge).

### `/unikit-references [add <path|url> | list | show <name> | refresh <name> | delete <name>]` - your own references

- Keeps your own reference material for the agents in `.unikit/references/` with an index: a local file or folder is copied word for word, a plain text or Markdown address is downloaded as a copy, any other page is recorded as a link with a note on when to read it. Nothing is summarised or rewritten.
- It never touches a `.unikit/references/bridges/` folder left by an earlier build.
- To make agents use an entry, name it in your request or point to it from a project rule (`/unikit-rules`).

---

## Agents

UniKit ships two tiers of agents - top-level **coordinators** (launched via `claude --agent <name>` or `kimi --agent <name>`) and **internal workers/sidecars** spawned by them - plus six **delegation aliases** in two families: the skill-loading `develop-agent` and `docs-agent`, which expand into `Agent(...)` calls whose prompt makes the subagent load the skill (a Skill-tool call on Claude Code, a read of the skill file elsewhere - see [Subagents](subagents.md#how-a-skill-reaches-a-subagent)), and the reconnaissance and validation aliases `recon-agent`, `check-agent`, `lens-agent` and `recon-writer-agent`, which expand into a dispatch declared in the calling skill's `## Delegation agents` - see [Subagents](subagents.md#delegation-aliases). Every launch - alias or not - takes a model and an effort by its role: [Subagent arguments](subagents.md#subagent-arguments).

After the Bootstrap refactor, pipeline skills (`/unikit-implement`, `/unikit-fix`, `/unikit-verify`) own code-writing inline and use `develop-agent` only for true parallel scopes or deep-dive single tasks. `docs-agent` keeps its usual role of updating documentation. Rule capture is delegated to nobody at all: `/unikit-implement` Step 5.2 and `/unikit-verify` Step 5 put the candidates to you and call `/unikit-rules` only with the batch you selected. The aliases exist so the type and the arguments of a launch are written once per skill, instead of at every call site - see [Subagents](subagents.md#delegation-aliases).

For the full reference - frontmatter, launch commands, design principles, sidecar output contracts - see [Subagents](subagents.md).

## See Also

- [Subagents](subagents.md) - coordinators, workers, sidecars, delegation aliases
- [Development Workflow](workflow.md) - how workflow skills connect end-to-end
- [Dynamic Memory](dynamic-memory.md) - Bootstrap pattern, how pipeline skills load rules, and `/unikit-execute`, the task skill with no plan
- [Plan Files](plan-files.md) - where workflow artifacts are stored
