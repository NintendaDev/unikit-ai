# UniKit CLI Contract

Machine-readable reference for AI skills invoking UniKit CLI commands.
Read this file before using `unikit-ai` commands via Bash tool.

## Exit Codes (`unikit-ai rules *`)

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Not found (rule id, config file, variadic install with every id failing, or `rules install defaults` where every bootstrap work item failed) |
| 2 | Network error / registry unreachable |
| 3 | Invalid arguments (bad id format, relative path, url format, unknown --module value, `rules install defaults` combined with rule ids, ambiguous `rules show` id that resolves in multiple modules) |
| 4 | Operation not permitted (file-exists guards outside variadic install) |
| 5 | Registry validation failed (bad manifest, schema mismatch, engine missing, empty `rules install defaults` bootstrap set — no rules for any module whose skills are installed) |
| 6 | Registry already initialized at target path (rules registry init) |
| 7 | Target path occupied by non-registry files (rules registry init) |
| 8 | Project out of date — run `unikit-ai update` before `rules sync` / `rules install`. Raised when the project migration chain still reports pending work: the memory layout or the workspace not yet relocated under the modular `code/` module, the `.unikit.json` MCP section not yet converted or not yet split into universal servers and engine bridges, bridge notes or plan files still in the 2.x form, or a project whose recorded version predates a migration this release ships |

## Rules Commands

### `unikit-ai rules list`

List available rules from the registry catalog. With NO --module it lists EVERY registered module as separate blocks (code first, then gamedesign) and emits a flat-all JSON; pass --module <id> to scope to one module (back-compat flat-single JSON). A module absent from the registry chain is skipped silently; an engine-partitioned module (code) whose engine is missing from the registry prints a warning to stderr and contributes an empty section (exit 0, NOT exit 1). exit 2 only when EVERY catalog in scope is unreachable; unknown --module values exit 3; exit 1 is reserved for a missing .unikit.json.
Flags: `--json`, `--engine <id>`, `--module <module>`
Output: JSON flat-all (no --module): { engine, rules: [{ id, module, category, description, version }] }. JSON flat-single (with --module): { engine, module, rules: [{ id, category, description, version }] }. category is the module tier (core/stack for code, core/library for gamedesign). Machine consumers should always send --module to get the stable flat-single form.

### `unikit-ai rules show <id>`

Preview a rule from the registry (full content with frontmatter). Module-agnostic by default: searches the id across EVERY registered module; pass --module <id> to restrict the search to one module. An id that resolves in more than one module is ambiguous and exits 3 (pass --module to disambiguate); an id found in none while at least one catalog is reachable exits 1; every catalog unreachable exits 2.
Flags: `--references`, `--module <module>`

### `unikit-ai rules install [defaults | ids...]`

Install rules from the registry. Bare (no arguments) prints command help and exits 0 — it installs nothing. The `defaults` keyword bootstraps every module whose SKILLS are installed, by each module policy: the code module installs all always-tagged (core) rules, the gamedesign module installs its entire catalog (core + library) when its skills are present — this is the bootstrap used by /unikit Step 9.2; modules absent from the registry are skipped gracefully. `defaults` cannot be combined with rule ids (exit 3). With one or more ids, installs them in a single call with one manifest fetch per module, scoped to the code module unless --module says otherwise, and prints an aggregated report: per-rule `✓ installed <cat>/<id> v<ver>` / `↻ already installed <cat>/<id>` / `✗ failed <cat>/<id>: <reason>` (non-code modules prefix the label with the module id, e.g. `gamedesign/library/<id>`) followed by a summary line `Rules: N installed, M already-installed, K failed`. Re-runs are idempotent; use --force to re-fetch rules already in state.
Flags: `--force`, `--module <module>`
Output: Human-readable aggregated report (or help text for the bare form). Exit 0 when bare (help) or ≥1 rule is installed/already-installed; exit 1 when every requested id failed (or every `defaults` bootstrap work item failed); exit 2 registry unreachable; exit 3 unknown --module value or `defaults` combined with ids; exit 5 engine missing or the `defaults` bootstrap set across all in-scope modules is empty; exit 8 project out of date (run `unikit-ai update` first).

### `unikit-ai rules sync`

Reconcile disk ↔ .unikit.json state and regenerate RULES_INDEX.md. By default refreshes registry-sourced rules whose version changed and skips locally-modified files with a warning. Accepted active MCP / bridge rules resolve complete bundles per id, also compare origin/body/reference changes at equal version, and are protected from prune on temporary registry gaps. Missing files are never installed by sync. Use --replace to overwrite local modifications and re-fetch rules at the same version; use --prune to remove obsolete stack rules that vanished from the registry; combine both for a full mirror (the old `sync --force`). Exits 8 when the project migration chain still has pending work (memory layout, workspace, the `.unikit.json` MCP and engine bridge sections, bridge notes or plan files) — run `unikit-ai update` first.
Flags: `--replace`, `--prune`

### `unikit-ai rules status`

Show installed rules with source, origin, version, hash. Covers every registered module by default (code first, then gamedesign); pass --module to scope to one.
Flags: `--json`, `--check-updates`, `--module <module>`
Output: JSON: { engine, registry, registryKind: "url" | "local" | null, rules: [{ name, module, category, source, origin, version, installed_hash }] }

### `unikit-ai rules registry`

Alias for `unikit-ai rules registry show`. Print the currently configured rules registry URL and its kind. Use the nested subcommands `show`, `set`, `reset`, `init` for the full surface.
Flags: `--json`
Output: Human text or --json: { configured: boolean, url: string, kind: "url" | "local" | null }

### `unikit-ai rules registry show`

Print the currently configured rules registry URL and its kind. Read-only — never touches `.unikit.json` or rule files.
Flags: `--json`
Output: Human text or --json: { configured: boolean, url: string, kind: "url" | "local" | null }

### `unikit-ai rules registry set <url>`

Set the rules registry URL (validated against the engine). Writes `.unikit.json.rulesRegistry` ONLY — does NOT touch rule files on disk or run a sync. After a set the CLI prints an info-block reminding the user to run `unikit-ai rules sync [--replace] [--prune]` when they want to pull content.
Flags: `--json`
Output: Human text + hints block; --json: { configured: true, url, kind }

### `unikit-ai rules registry reset`

Reset the rules registry URL to the default (official `NintendaDev/unikit-ai-rules`). Writes the literal `OFFICIAL_REGISTRY_URL` into `.unikit.json.rulesRegistry` (same value the wizard writes when the user declines a custom registry during init). Does NOT touch rule files on disk. Legacy projects with `rulesRegistry: null` still load correctly via `resolveRegistryUrl()`. Run `unikit-ai rules sync` afterwards to reconcile against the default registry.
Flags: `--json`
Output: Human text + hints block; --json: { configured: true, url, kind }

### `unikit-ai rules registry init [path]`

Scaffold a new local schema:2 rules registry at the target path. Copies package.json, RULE_TEMPLATE.md, scripts/build-manifest.js from the bundled snapshot and creates code/<engine>/{core,stack}/ for the project engine (from .unikit.json) or all 4 engines when run outside a UniKit project, plus the reserved gamedesign/{core,library}/ tree. Writes a schema:2 manifest.json directly (does not run build-manifest.js). Does not touch git or the caller project .unikit.json. Exit codes: 6 (already initialized), 7 (path occupied).

### `unikit-ai rules registry migrate [path]`

Migrate a local rules registry on disk from schema:1 (flat <engine>/<tier>/) to schema:2 (code/<engine>/<tier>/), relocating rule files and rewriting manifest.json. Idempotent — a second run is a no-op. Targets the given path, or the configured rulesRegistry when it is local; remote registries cannot be migrated (clone locally first). Exit codes: 0 (migrated or already latest), 1 (target manifest missing), 3 (no local target), 5 (resulting manifest invalid / unsupported schema).

### `unikit-ai rules registry status [target]`

Report a registry's physical schema and whether the CLI can migrate/write it. Distinct from `unikit-ai rules status`, which lists the project's installed rules — this inspects the registry SOURCE (write/migrate capability). Reads the raw schema from a single source (no fallback chain). Defaults to the configured registry; pass [target] to inspect another. Exit codes: 0 (reachable, schema ≤ latest), 2 (unreachable), 5 (schema > latest, unsupported).
Flags: `--json`
Output: Human table + verdict line, or --json: { target, kind: "local" | "remote", schema: number | null, isLatestSchema, readable, writable }

## Genres Commands

Genre profiles are a bundled, read-only catalog. Genres reuse the exit-code table above but only ever return codes **0** (success), **1** (not found / no `.unikit.json`), and **3** (invalid args) — there is no network (exit 2) and no migration gate (exit 8).

### `unikit-ai genres list`

List the bundled, read-only genre profiles (the §4.1–4.6 genre-matrix catalog). Reads the bundled profiles directly and loads `.unikit.json` ONLY to mark which are installed — a missing config is NOT an error. Always exit 0.
Flags: `--json`
Output: JSON: { genres: [{ id, name, confidence: "high"|"medium"|"low", default_flow_mode: "linear"|"conditional"|"emergent", platform_default: string | null, installed: boolean }] }. Every human column (ID/Name/Confidence/Flow/Installed) is present as a JSON field.

### `unikit-ai genres show <id>`

Print a single genre profile. The argument accepts the canonical id OR any alias (resolved exactly, case-insensitively). An empty argument exits 3 (invalid args); an unresolvable id/alias exits 1 (not found). Human and JSON render from the same profile object.
Flags: `--json`
Output: JSON: the full profile object { schema_version, version, id, name, aliases, summary, confidence, default_flow_mode, default_packs, seed_systems, seed_content_types, seed_entities, seed_resources, critical_sections, review_emphasis, platform_default? }.

### `unikit-ai genres install [ids...]`

Install one or more genre profiles into `.unikit/system/gamedesign/genres/<id>.json` and record them in `.unikit.json` (`genres.installed`, keyed by canonical id). Each argument accepts an id OR alias. No arguments exits 3 (invalid args); a missing `.unikit.json` exits 1. Idempotent: an already-installed profile prints `↻ already installed <id>` and is skipped (re-copied under --force). Prints a per-profile report (`✓ installed <id> v<ver>` / `↻ already installed <id>` / `✗ unknown genre: <id>`) and a summary `Genres: N installed, M already-installed, K failed`. This command is normally driven by `unikit-gd-spec` (best-fit resolve of a descriptive genre hint), not typed by the user. Exit 1 only when every requested id was unknown.
Flags: `--force`
Output: Human-readable per-profile report + summary line. Exit 0 when ≥1 profile installed/already-installed; exit 1 when no `.unikit.json` or every requested id was unknown; exit 3 when no ids were given.

## Engine Commands

`engine set` reuses the exit-code table above but only ever returns the codes below.

| Code | Meaning |
|------|---------|
| 0 | Success, or the project is already on that engine (nothing is written) |
| 1 | No `.unikit.json` in the current folder |
| 2 | Rules registry unreachable — the engine was not changed (every registry read happens before the first write) |
| 3 | Unknown engine id, unknown bridge id in `--bridges`, a malformed `--bridges` list, or no `--bridges` without a terminal while the new engine has bridges |
| 8 | Project out of date — run `unikit-ai update` first |

### `unikit-ai engine set <id>`

Switch the project to another engine (an engine id as `init` offers them; an unknown id lists the known ones). Asks which bridges of the new engine to select (pre-checked: the bridges both engines share, otherwise the package default) or takes them from `--bridges`; drops the bridges of the previous engine from the selection and removes their entries from the agent settings files (a command-line bridge has no entry and is never removed by name); fetches the `code` rules installed from the registry again for the new engine without a version check, keeps a locally edited rule with a warning, removes a rule the new engine does not have (with its reference files), and leaves `source: local` rules, bridge rules and the `gamedesign` module alone; writes `engine` to `.unikit.json`; then runs a normal `unikit-ai update` (skills, subagents, extensions and their replacements, grants, injections, bridge rules and notes, system files, the rules index). Editing `.unikit.json` by hand and running `update` keeps working but leaves the previous bridges selected.
Flags: `--bridges <ids>|none`
Output: Human-readable: one summary line `Engine: <from> → <to>. Bridges: <ids|none>. Code rules: N refetched, M removed, K kept.` followed by the update report. Exit 0 also when the engine is already the requested one.

## Config Commands

`config` reuses the exit-code table above but only ever returns the codes below.

| Code | Meaning |
|------|---------|
| 0 | Success — including a read that finds the key `unset` and an `unset` with nothing to remove |
| 1 | No `.unikit.json` in the current folder for `--project`, or no `.unikit/config.yaml` to write into (run /unikit first — the CLI never creates the project file); also an unexpected failure such as an unreadable config template of a damaged package (its message, never a stack trace) |
| 3 | Invalid arguments: a malformed key, a value of the wrong type, both or neither of `--project` / `--global` on a write, a key no catalog declares, a key of the section of an installed extension whose name has a dot, a section where a value is written or removed, an extra argument, or an unknown option (a value that starts with `-` goes after `--`) |
| 4 | `config edit` without a terminal — use `config set` / `config unset` |
| 5 | The settings file to write is not valid YAML, is written in flow style where the edit lands, the edit would change other settings, or the file could not be written — nothing is written |

### `unikit-ai config get <key> [--project|--global]`

Print the value of one dotted key and where it comes from. Without a flag the project file wins over the global file (mappings merge key by key, a list or a scalar of the project replaces the global one); `--project` or `--global` read that one file. The CLI knows no defaults: a key in neither file is `unset`, and the skill applies its own default. A settings file that does not parse is ignored with one WARN line on stderr. Outside a project only the global file is read. Exit 0 on every read.
Flags: `--project`, `--global`, `--json`
Output: {"value": <value|null>, "source": "project|global|merged|unset"} with --json (one line on stdout); without it the value as text (a section as YAML), nothing when unset.

### `unikit-ai config list [--project|--global]`

List the keys of the framework (read from the config template) and of the installed extensions (their `settings` in `extension.json`), plus every key a file holds that no catalog declares, with the value of each file and the value in effect. Outside a project there is no PROJECT column.
Flags: `--project`, `--global`, `--json`
Output: Text: columns KEY, PROJECT, GLOBAL, EFFECTIVE (`<value> (<source>)`, `—` when absent); with a flag KEY and that file. --json: [{ key, type, values?, project?, global?, value, source }].

### `unikit-ai config set <key> <value> --project|--global`

Write one value into the project file or the global file (exactly one flag); a value that starts with `-` goes after `--` (`config set --project <key> -- -5`). The key must be declared — by the template, or by the `settings` of an installed extension (a key of an extension not installed here is written unchecked, with the type its text has: `true`/`false`, a number, otherwise a string); the value is checked against its type (`true`/`false`, a number, one of an enum). The file changes in one place only: comments, alignment and every other value stay byte for byte. The project file must already exist (/unikit creates it); the global file and its folder are created on the first write.
Flags: `--project`, `--global`
Output: One line `Set <key> = <value> in <file>`.

### `unikit-ai config unset <key> --project|--global`

Remove one key from the project file or the global file (exactly one flag); a section left empty goes too, and comments stay. A whole section is not removed (exit 3). The key is not checked against the catalog, so a misspelt key can be removed. A key that is not set is not an error.
Flags: `--project`, `--global`
Output: One line `Removed <key> from <file>` or `<key> is not set in <file>`.

### `unikit-ai config edit [--project|--global]`

Edit settings in a table (one file per run); needs a terminal. In a project it asks once which file to edit (`--project` / `--global` skip the question; without `.unikit/config.yaml` it edits the global file); outside a project it edits the global file. The other file is shown read-only, and the value in effect is recomputed before saving. Arrows pick a row, Enter picks or types a value; a value can be removed from the edited file. All changes are written once, on save, by the same one-place edits as `config set`; exit without saving asks before discarding.
Flags: `--project`, `--global`
Output: Interactive. `Saved N change(s) to <file>` on save; the file is read again before saving, so a change made to it meanwhile is kept, and a refused or failed save keeps the changes pending. Exit 4 without a terminal, 1 when `--project` has no project file, 5 when the file to edit is not valid YAML.

## General Commands

### `unikit-ai init`

Initialize UniKit in current project (interactive wizard). After MCP / bridge selection, offers available registry memory rules, all checked by default; confirming no rows declines them without disabling providers. Re-init preserves installed rule provenance and removes only unchanged managed rules after refusal or provider removal.

### `unikit-ai update`

Update installed skills, agents, and rules to latest version. New or missing MCP / bridge rules require a fresh choice with both stdin/stdout attached to a terminal; non-TTY runs leave them pending and saved refusals are preserved. --force does not consent to new provider rules. To update the CLI package itself, run `unikit-ai self-update`.
Flags: `--force`, `--install-new`, `--skip-new`

### `unikit-ai self-update`

Update the unikit-ai CLI itself to the latest version from npm registry. Detects the package manager (npm/pnpm/yarn/bun/mise/volta) from the binary path and runs the appropriate install command. Interactive by design — skips silently in non-TTY environments. No flags.

