# Knowledge Base, Rules, Modules & Registry

Read this when the user asks about rules, memory, the knowledge base, the rules registry, or
turning documents into rules. This area changed substantially after the early tutorials — most
notably it is now **two modules**, and `/unikit-memory` can **distil books and articles** into
rules. Call those out when relevant; users coming from the old single-module world will not
expect them.

---

## Dynamic memory in one paragraph

Rules live under `.unikit/memory/<module>/<tier>/` and are listed in a per-module
`RULES_INDEX.md`. Skills don't load every rule at session start — they read the index and
**dynamically load only the rules relevant to the current task** (matched by each rule's
`Load when` line). Above the memory there is `.unikit/RULES.md`, a project-local override file
with the **highest priority**. A long `RULES.md` can be split into common rules and topic files
in `.unikit/rules/` that load only when the work matches their `Load when`.

Priority (highest wins): `.unikit/RULES.md` (+ its topic files) → `.unikit/ARCHITECTURE.md` (+ its topic files) →
module `core` rules → module `stack`/`library` rules.

---

## The two modules (the key change)

UniKit's knowledge base is now **modular**. Two modules ship:

### `code` module — engine-aware development rules
- Path: `.unikit/memory/code/{core,stack}/`
- **core** = universal best practices independent of any framework (code style, architecture
  principles, testing conventions, performance). Engine-partitioned and bootstrapped on init.
- **stack** = per-framework rules (one file per library: a DI container, a tween library, a
  reactive library, an async library, etc.), loaded on demand.

### `gamedesign` module — GDD domain knowledge
- Path: `.unikit/memory/gamedesign/{core,library}/`
- **Semantics are inverted vs `code`:**
  - **core** = canonical, official-backed *design* knowledge (12 domain rules: frameworks,
    player-motivation, core-loops, balance, economy, progression, level-design, narrative,
    ux-onboarding, accessibility, liveops, monetization-ethics). Loaded on demand by `Load when`.
  - **library** = an empty *studio slot* for your project's own custom design rules.
- Not engine-partitioned. Resolves "per-id merge" (a studio rule overrides the canonical one of
  the same id; missing ids backfill from official).

When the user works with `/unikit-memory` or `/unikit-rules-registry`, the **module** is chosen
by the `--module code | gamedesign` flag, or inferred from context, or asked if ambiguous. For
design knowledge, pass `--module gamedesign`.

---

## System assets — not rules, not user-editable

Alongside the memory there is `.unikit/system/`, written by `init`/`update` and **rewritten every
time**. Editing these by hand is pointless. The user does not curate them; the CLI does.

Relevant to the dev pipeline:

- `dev-principles.md` — the canonical engine development principles + workflow. Read on Bootstrap
  by `/unikit-implement`, `/unikit-fix`, `/unikit-verify`, `/unikit-improve`, `/unikit-execute`,
  `/unikit-bridge-audit`, and the `unikit-implement-coordinator` and `unikit-implement-worker` agents.
- `engine-bridges/BRIDGES.md` and `engine-bridges/<bridge>/{INDEX,verification}.md` — `BRIDGES.md` lists the **engine bridges the project actually selected**
  (the package's default order and one block per bridge); next to it, **one rules tree per
  bridge**, delivered verbatim from the package with a provenance stamp. A tree records
  **exceptions, not capabilities**: no tool names, no inventory of what the server cannot do —
  only checks to perform. `INDEX.md` carries a base section (read in full, once, at Bootstrap by
  everyone using an engine bridge) plus a check table keyed by **area**, which implement / fix /
  execute / verify read by grep — their own work kind's area, plus every cross-cutting area.
  `verification.md` is read by `/unikit-verify` **only**, and calibrates which gates are
  reachable; **GATE LIFTED** is a runtime verdict verify reaches by trying and producing the
  evidence of absence — it is never pre-written into the file. Changing the selection or the engine
  replaces the trees (stale files are deleted, and so is the 2.x `engine-mcp/` folder). Not every
  bridge ships a tree, and a missing file changes nothing: no known exceptions is not the same as
  no capabilities, so nothing is disabled and nothing becomes manual.
- `.unikit/bridges.yaml` — the order of the bridges, kept by `init`/`update` (an order you edited is kept);
  `.unikit/bridge-routing.md` — optional routing rules (`/unikit-bridge-route`); the stack rule whose id
  is the provider's file id is optional registry memory. `init` offers only complete bundles after
  the provider checkboxes, all checked even on re-init; unchecking every rule is allowed. Choices
  live separately in `.unikit.json` under `rules.providerSelection` (`true`, `false`, missing =
  undecided). Terminal `update` asks about new/missing undecided or accepted files; non-TTY leaves
  them pending and `--force` supplies no consent. A refusal survives update. Dropping a provider
  or explicitly refusing an offered rule removes only an unchanged registry file with a recorded
  hash; edited/local/untracked rules and shared references stay. Missing sources preserve earlier
  choices and files. Body, version, origin and all references come from one source per id, trying
  primary → official → bundled. Existing accepted provider rules use this resolver in sync,
  including source/body/reference changes at equal version; missing files are never installed by
  sync and temporary gaps do not make accepted rules obsolete under prune. Explicit
  `rules install <id>` still works after refusal. Built-in bridge trees, settings, grants, notes
  and order keep their own lifecycle. Neither order nor routing is a system asset.
- `.unikit/bridge-notes/<bridge>.md` — **not** a system asset, and deliberately outside
  `system/`: the project's own findings about that bridge, in the same area-keyed form, read by
  the same greps. `init` / `update` never rewrite them (only rename a file into `archive/` when
  its bridge leaves the selection, and back). Written by `/unikit-bridge-trap`, curated by `/unikit-bridge-audit`.
- `.unikit/references/` — **not** a system asset and never rewritten by `init` / `update`: `INDEX.md` and `user/` hold your own references (`/unikit-references`). A `bridges/` folder left by an earlier build is not used any more; delete it by hand.
- `cli-contract.md`, `gate-result-contract.md`, `modules.yml`, `gamedesign/` — contracts read on
  demand by the skills that need them.
- `ultra-plan-read.md` — the ultra plan bundle reader contract, read by `/unikit-implement`,
  `/unikit-verify`, `/unikit-improve` and `/unikit-commit` only when the plan is an ultra bundle.
- `research-link.md` — the `## Based on` contract (entry format, hash command, drift ladder), read by
  `/unikit-plan`, `/unikit-implement`, `/unikit-verify` and `/unikit-improve` only when a plan
  links a research.
- `research-hash.mjs` — the script those skills run for `Summary SHA256`: it reads the manifest
  itself, needs only Node and gives the same digest in any shell.
- `tree-hash.mjs` — the script `/unikit-implement` and `/unikit-verify` run for `tree-sha256`, and
  `/unikit-plan` for its change guard: it calls `git` with no shell, so it needs only Node and git
  and gives the same digest in any shell.
- `plan-boundaries.md` — where a plan, a module and a push start and end (base branch, plan
  start, module boundary, push target), read by `/unikit-verify`, `/unikit-implement`,
  `/unikit-commit` and `/unikit-pr`.
- `merge-analysis.md` — how to read a merge before it happens (the three commits, `git merge-tree`
  prediction, a directive per conflicted file), read by `/unikit-explore` and `/unikit-plan` only
  when asked to merge a named branch.
- `balance-handback.md` — the format of the report that carries a balance checkpoint's measurements
  back (header, table, matching keys, receiving), read by `/unikit-plan`, `/unikit-implement`,
  `/unikit-verify` and `/unikit-gd-balance`.
- `prototype-profile.md` — how a plan built from experiment cards or another experiment source is executed (what stays
  mandatory, what is softened, what is switched off, the branch check), read by `/unikit-implement`,
  `/unikit-verify`, `/unikit-pr`, `/unikit-improve`, `/unikit-review`, `/unikit-fix`,
  `/unikit-execute`, `/unikit-commit` and their subagents, only when the plan has `## Experiment Context`.
- `subagent-arguments.md` — how the model and the effort of a subagent are settled (your word in the
  request or earlier in the session, then the config key of the launch's role, then the built-in value);
  `inherit` means no override and the runtime's own default, not necessarily the session model. Read by
  the skills that launch a subagent, and by the two coordinators, before their first launch.
- `subagent-roles.md` — which role (reader, validator or executor) each subagent launch has, so that its
  model and effort are read from the right config key; read together with `subagent-arguments.md`.
- `.kimi-code/kimi-subagent-models.toml` — three role aliases for Kimi (reader, validator, executor),
  delivered only for Kimi and removed with it, for manual merging into the user's global Kimi config;
  example model metadata must be verified against real entries. Role assignments live in
  `.unikit/config.yaml`, and UniKit never writes that global config.
- `user-questions.md` — how a skill asks you a question (what is chosen and what each option changes
  printed first, then the question tool of your agent, the run waiting in the same turn for your
  answer); read by the skills that ask you a question, before their first question.

---

## Turning a rule into the knowledge base (the everyday flow)

1. **Quick capture** — `/unikit-rules <one-liner>` appends to `.unikit/RULES.md`. Use it as a
   testing ground / inbox; it's auto-loaded by `/unikit-implement`. Every rule list is flat:
   one line, one directive. A growing file can be split into topics that load only when the
   work matches — `/unikit-rules optimise`, which the skill also offers by itself;
   `/unikit-rules compact` shortens rules in place, and `/unikit-rules prune` deletes the ones
   you pick from an evidenced candidate list. Each mode is also started by a request in plain
   words; the keyword stays the exact form.
2. **Promote** — `/unikit-memory migrate-rules` moves a matured `RULES.md` entry into the proper
   `core`/`stack`/`library` rule file (with conflict handling and a `no-migrate` tag option).
3. **Generate / research** — `/unikit-memory <description or source>` creates a full rule. It
   checks the registry first and offers to install a vetted version instead of regenerating.

Rule of thumb: a rule is only worth keeping if it carries **your** experience or is distilled
from **real documentation**. A rule the agent could've written from its own training just wastes
context.

---

## Distilling books / articles / docs into rules (new capability)

`/unikit-memory` can take a **source** and distil it into rules — not just a typed description:

- **Sources:** a URL, a local file, a whole folder, a PDF, or an EPUB/FB2 book.
- It runs a research pipeline: builds a Source Inventory, enriches via Context7 docs, then
  **distils (does not copy)** the material into actionable rules with original examples, and
  records provenance in a `## Source Map` section.
- **Reference extraction (Candidate Analyzer):** large/optional/lookup-shaped sections (big
  tables, exhaustive component indexes) are split into on-demand reference files so the main rule
  stays lean. It asks before extracting (Tier 1 = confident, Tier 2 = borderline).
- **Big sources** (folders, PDFs, EPUB/FB2, oversized text) go through a helper that chunks them
  first; it needs a Python 3 interpreter (probe-gated — falls back to manual extraction if absent).
- **`optimise`** — `/unikit-memory optimise [rule names]` retroactively slims existing bloated
  rules by moving big sections into reference files (content moves, never deleted; confirmed first).

So "make rules from this Zenject docs page / this design book / this folder of articles" →
`/unikit-memory <path-or-url>` (add `--module gamedesign` for design material).

A practical technique for large frameworks: first generate a table-of-contents reference (full +
short) of the framework's components, then `/unikit-memory` builds the rule pointing at those
references — so the agent never duplicates a component that already exists.

---

## The external rules registry (sharing rules across projects)

Rules can be published to a registry and pulled into other projects. Resolution uses a 3-level
fallback chain: your **primary custom** registry → the **official** registry → a **bundled**
snapshot shipped with the package.

Drive it from the skill or the CLI:

- **Skill — `/unikit-rules-registry`** (orchestrates the CLI, with a write-capability gate):
  - `create` — scaffold a new local registry and seed it from your `.unikit/memory/`.
  - `update` — push your memory changes into the local registry with automatic semver bumps.
  - `sync` — pull registry updates back into your project.
  - Important: **create/update require a local-folder registry** (version bumping doesn't work
    against a plain GitHub-URL registry — clone it locally first). `sync` works against either.

- **CLI — `unikit-ai rules ...`** (direct/scriptable):
  - `rules list` — what the registry offers (module-aware).
  - `rules show <id>` — preview a rule.
  - `rules install <id> [<id>...]` — install specific rules; `rules install defaults` bootstraps.
  - `rules status` — what's installed (source, origin, version).
  - `rules sync` — reconcile disk ↔ state + regenerate the index.
  - `rules registry show | set <url> | reset | init [path] | migrate [path] | status` — manage which
    registry the project uses (`set`/`reset`/`init`/`migrate` don't auto-sync; pair with `rules sync`).

Schema note: the registry layout is **schema:2** (module-partitioned). `rules registry migrate`
upgrades an old schema:1 local registry in place.

- **CLI — engine and settings:**
  - `engine set <id> [--bridges a,b|none]` — switch the project's engine: bridges, the `code`
    rules of the new engine, then a normal `update`.
  - `config get <key> [--project|--global] [--json]` — one setting and where it comes from;
    the project value wins over the global `~/.unikit/config.yaml`.
  - `config set|unset --project|--global <key> [<value>]` — change one value, comments kept.
  - `config list` — every key with its project, global and effective value.
  - `config edit` — the same as a table in the terminal.

---

## Skill vs CLI — which to tell the user

- **Use `/unikit-memory`** for anything source-backed (a link, file, folder, book, PDF) or a
  researched rule — it does the research, distillation, reference extraction, and index update.
- **Use `/unikit-rules`** for a quick one-line convention typed as a prompt; `optimise` splits a
  big `RULES.md` into topics that load only when needed, `compact` shortens its rules, and
  `prune` deletes the ones you no longer want.
- **Use `/unikit-rules-registry`** to publish/pull rules between projects (handles seeding,
  diffing, semver, manifest, and state in one go).
- **Use the raw `unikit-ai rules ...` CLI** for direct, scriptable ops: install a specific rule,
  inspect the catalog/state, reconcile after manual edits, or point the project at a registry.

---

## Further reading (project docs)

- `docs/dynamic-memory.md` — how dynamic memory and the Bootstrap pattern work.
- `docs/rules-registry.md` — the underlying `unikit-ai rules` CLI in depth.
- `docs/getting-started.md` — install, supported agents, CLI commands.
- `docs/evolve.md` — the fix → patch → evolve → rules learning loop.
