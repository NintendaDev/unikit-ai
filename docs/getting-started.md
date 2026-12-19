[Back to README](../README.md) · [Agents →](agents.md)

# Getting Started

## What is UniKit AI?

UniKit AI is an **AI-powered game code development toolkit**. It bootstraps an AI coding agent for your game project by:

1. **Detecting the engine** - Unity, Godot 4, Godot 4 .NET, or Unreal Engine 5
2. **Installing skills and subagents** - 39 skills (26 code-pipeline + 13 game-design) tailored to the selected engine, grouped by category so you only install what you need, plus 8 background agents (sidecars, coordinators, workers) for Claude Code and Kimi Code - other agents run those workflows inline, see [Agents](agents.md)
3. **Wiring the knowledge base** - a remote rules registry feeds dynamic memory, module-aware (`code` and, if you install the game-design skills, `gamedesign`), with core rules always loaded and stack/library rules loaded by task context
4. **Configuring engine bridges and MCP servers** - the Unity CLI and the MCP servers of the engine (real-time console / tests), Context7 (up-to-date library docs), plus an optional GitHub MCP for `/unikit-pr` and an optional Playwright MCP for checking a web build in a browser, for agents that support MCP
5. **Providing a spec-driven workflow** - explore → plan → improve → implement → review → verify → commit, with self-learning patches feeding back into the rules. A parallel `gamedesign` pipeline (brainstorm → spec → system/flow/content → review/verify) authors the GDD that code plans read from

## Supported Agents

UniKit supports eight AI coding agents. Select one or more during `unikit-ai init` - the CLI installs skills with per-agent path rewriting so every selected agent receives the correct format.

| Agent | Config Directory | Skills Directory | MCP Support |
|-------|-----------------|-----------------|-------------|
| Claude Code | `.claude/` | `.claude/skills/` | Yes (`.mcp.json`) |
| Codex CLI | `.codex/` | `.codex/skills/` | Yes (`.codex/config.toml`) |
| Cursor | `.cursor/` | `.cursor/skills/` | Yes (`.cursor/mcp.json`) |
| Qwen Code | `.qwen/` | `.qwen/skills/` | Yes (`.qwen/settings.json`) |
| OpenCode | `.opencode/` | `.opencode/skills/` | Yes (`opencode.json`) |
| Antigravity | `.agents/` | `.agents/skills/` | Yes (`.agents/mcp_config.json`) |
| Kimi Code | `.kimi-code/` | `.kimi-code/skills/` | Yes (`.kimi-code/mcp.json`) |
| Universal / Other | `.agents/` | `.agents/skills/` | Yes (`.mcp.json`) |

The wizard renders a single flat selection checkbox with one row per agent.

## Prerequisites

- **Node.js** >= 18
- A supported game project: **Unity**, **Godot 4**, **Godot 4 .NET**, or **Unreal Engine 5**
- An AI coding agent (Claude Code, Codex CLI, Cursor, Qwen Code, OpenCode, Antigravity, Kimi Code, or any other agent that reads `.agents/skills/` through Universal / Other)
- Recommended: an engine bridge installed (see [Configuration](configuration.md#mcp-configuration) and [MCP Servers](#mcp-servers) below)

## Your First Project

```bash
# 1. Install UniKit AI
npm install -g unikit-ai

# 2. Go to your game project root
cd my-game-project

# 3. Initialize
unikit-ai init
```

The `init` wizard handles installation and optional MCP / bridge rules. Project context and other starter rules are bootstrapped by `/unikit` afterwards. Specifically:

1. **Agents** - multi-select checkbox with one row per agent. Pick one or more; each selected agent gets its own skills and MCP files written in the correct per-agent format, plus subagents where the agent supports them
2. **Engine** - Unity / Godot 4 / Godot 4 .NET / Unreal Engine 5. On a repeat `init` the engine is reused from `.unikit.json` and the prompt is skipped
3. **Skills** - grouped multi-select checkbox (Core, Memory and rules, Code, Game Design, Tools). On a fresh `init` every skill is checked by default; uncheck any you don't want (at least one is required). On a repeat `init` the previously installed set is pre-checked, and de-selecting a skill removes it on save
4. **Custom rules registry** - confirm Y/N. If yes, enter a URL or local path; invalid registries offer retry / skip (skip falls back to the official registry `NintendaDev/unikit-ai-rules`)
5. **Engine bridges and MCP servers** - two groups of checkboxes: the universal MCP servers (Context7, optional GitHub and Playwright) and the engine bridges of the engine you selected; tick any number of bridges. The order of the bridges is not asked here - `/unikit` sets it
6. **MCP / bridge rules** - one checkbox containing only rules with a readable body and all required references. All rows start checked, even on repeat `init`; uncheck any or all. No available rules means no screen. Declining a memory rule keeps the provider configured and its built-in bridge rules tree installed. See [optional provider rules](configuration.md#bridge-order-routing-and-the-rule-of-a-bridge) for update, restoration and cleanup behavior.

After `init` finishes, open your AI agent and run `/unikit`:

```bash
/unikit
```

`/unikit` is where the AI context actually gets generated:

- scans the game project, detects the full tech stack, asks targeted questions to fill in gaps
- generates `.unikit/DESCRIPTION.md`, `.unikit/ARCHITECTURE.md` (a single root at first; once the file grows, `/unikit-architecture optimise` splits it into topic files in `.unikit/architecture/`), `AGENTS.md`, and `.unikit/config.yaml`
- calls `unikit-ai rules install defaults` to bootstrap rules for every module whose skills are installed
- drives stack rule selection - for each detected framework it either pulls a pre-built rule from the registry or generates one on the fly via `/unikit-memory` (Context7 + web research)
- checks the engine bridges (is the Unity CLI there, is the package in the project)
On a project that already has a `.unikit/config.yaml`, `/unikit` opens a returning-project menu (update the config, check the bridges, create rules for new frameworks, refresh the description) instead of running the setup again.

From then on, the dynamic memory is ready and you can start building features:

```bash
# 1. Optional discovery before planning
/unikit-explore Add item rarity system

# 2. Create a plan
/unikit-plan Add item rarity system

# 3. Implement the latest plan
/unikit-implement
```

## CLI Commands

### Installation lifecycle

```bash
unikit-ai init                 # Run the wizard, install skills / subagents / MCP
unikit-ai self-update          # Update the unikit-ai CLI itself to the latest npm version
unikit-ai update               # Re-install only changed skills (hash-based) and sync rules
unikit-ai update --install-new # Also install skills newly added to the package (non-interactive)
unikit-ai update --force       # Clean reinstall of skills and force-refresh every installed rule
```

`update` uses SHA-256 hashes on every skill directory (engine files included) to detect drift, and reconciles `.unikit/memory/` against the configured registry (pulling newer versions of rules already marked `source: registry` and regenerating `RULES_INDEX.md`). It never contacts `registry.npmjs.org`.

When a package upgrade adds new skills, an interactive `update` (on a TTY, no flag) lists them as a checkbox prompt with every entry **pre-checked** — new skills are opt-out, so pressing Enter installs all of them and you uncheck the ones you want to skip. `--install-new` installs them all non-interactively, `--skip-new` always skips, and a non-TTY `update` skips them silently (CI-safe). Installing the first skill of a module (for example a `unikit-gd-*` game-design skill) also bootstraps that module's rules, so opting into a new module's skills delivers its rules too.

`self-update` is a separate command dedicated to upgrading the `unikit-ai` binary itself. It detects the active package manager (`npm`/`pnpm`/`yarn`/`bun`/`mise`/`volta`) from the binary path and runs the matching global install. Interactive by design - in non-TTY environments it prints a "skipping" notice and exits 0. No flags. Run it before `unikit-ai update` whenever you want to pick up a newer package.

### Engine and settings

```bash
unikit-ai engine set <id>            # Switch the engine (asks for bridges)
unikit-ai engine set <id> --bridges a,b|none
unikit-ai config get <key> --json    # One setting and its source
unikit-ai config get <key> --project # Read one file only (or --global)
unikit-ai config set --project <key> <value>
unikit-ai config set --global <key> <value>
unikit-ai config unset --global <key>
unikit-ai config list                # Each key: project, global, effective
unikit-ai config edit                # The same as a table in the terminal
```

`engine set` selects the bridges of the new engine, fetches the `code` rules for it and runs a normal `update` - see [Switching the engine](configuration.md#switching-the-engine). The `config` commands read and write `.unikit/config.yaml` and the global `~/.unikit/config.yaml`; a project value wins - see [Global settings](configuration.md#global-settings--unikitconfigyaml).

### Rules management

Rules are first-class and have their own subcommand group. Full reference lives in [Rules Registry](rules-registry.md); the common commands:

```bash
unikit-ai rules list                     # List available rules (all modules; scope with --module)
unikit-ai rules show <id>                # Preview a rule (searches all modules; scope with --module)
unikit-ai rules install                  # Prints help - installs nothing
unikit-ai rules install defaults         # Bootstrap rules for every installed module
unikit-ai rules install <id> [<id>...]   # Install specific rules
unikit-ai rules sync                     # Reconcile disk ↔ state, regenerate RULES_INDEX.md
unikit-ai rules sync --replace --prune   # Overwrite local edits and drop obsolete stack rules
unikit-ai rules status                   # Show installed rules and their sources
unikit-ai rules registry [show|set|reset|init|migrate|status]  # Manage and inspect the registry
```

### Extensions

```bash
unikit-ai extension add <source> [--skip-skills a,b] [--skip-subagents x] [--skip-mcp k] [--yes]  # Install from local path, git URL, or GitHub shorthand (menu in a terminal)
unikit-ai extension select <name>        # Choose which items of an installed extension are installed
unikit-ai extension list                 # List installed extensions
unikit-ai extension update [--force] [--install-new|--skip-new]  # Check and update extensions
unikit-ai extension remove <name>        # Remove an installed extension
```

See [Extensions](extensions.md) for authoring guidelines.

## What Gets Installed

### Skills (39)

All skills use the `unikit-` prefix and are installed to the agent's skills directory. The install wizard groups them into the same five categories shown in the Step 3 picker above:

| Category | Skills |
|----------|--------|
| **Core** | `unikit`, `unikit-help` |
| **Memory and rules** | `unikit-memory`, `unikit-rules`, `unikit-rules-registry`, `unikit-skills-context` |
| **Code** | `unikit-architecture`, `unikit-archive`, `unikit-commit`, `unikit-evolve`, `unikit-execute`, `unikit-explore`, `unikit-fix`, `unikit-implement`, `unikit-improve`, `unikit-plan`, `unikit-pr`, `unikit-review`, `unikit-roadmap`, `unikit-verify` |
| **Game Design** | 13 `unikit-gd-*` skills - GDD authoring (brainstorm, spec, system, flow, content), research (explore, recon), balance (balance), experiments (experiment), quality (review, verify), dispatch (apply), and export (docs). See [Game-Design Module](gamedesign.md) |
| **Tools** | `unikit-bridge-audit`, `unikit-bridge-route`, `unikit-bridge-trap`, `unikit-docs`, `unikit-references`, `unikit-todo` |

26 skills form the code pipeline (Core + Memory and rules + Code + Tools); the 13 Game Design skills are a separate, optional module - see [Skills Reference](skills.md) for the full per-skill breakdown.

### Subagents (8)

Background sidecars and coordinators for parallel execution and read-only audits. They are installed into `<agent-config>/agents/` for Claude Code and Kimi Code only; see [Agents](agents.md) and [Subagents](subagents.md).

| Subagent | Role |
|-------|------|
| `unikit-implement-coordinator` | Dependency-aware plan execution coordinator |
| `unikit-implement-worker` | Single-task worker spawned by the coordinator |
| `unikit-plan-coordinator` | Feature-plan polishing coordinator |
| `unikit-plan-polisher` | Single-pass plan refiner spawned by the coordinator |
| `unikit-architecture-sidecar` | Read-only architecture audit |
| `unikit-commit-sidecar` | Commit readiness, split and exclusions (writes no message) |
| `unikit-review-sidecar` | Read-only code review |
| `unikit-docs-sidecar` | Documentation drift detection |

Workflow skills (`/unikit-implement`, `/unikit-fix`, `/unikit-verify`) own code-writing directly. They load rules and engine principles once at the start of execution (Bootstrap) and then implement tasks inline with `Read/Edit/Write/Bash`. The skill-loading delegation aliases - `develop-agent`, `docs-agent` - still expand to `Agent(...)` calls whose prompt makes the subagent load the skill - a Skill-tool call on Claude Code, a read of the skill file elsewhere (see [Subagents](subagents.md#how-a-skill-reaches-a-subagent); the subagent type is the one of your agent, see [Subagents](subagents.md#subagent-profile-per-agent)) - but `develop-agent` is now reserved for true parallel scopes or deep-dive single tasks, not for every task. Read-only work goes through the `recon-agent` alias instead.

### Dynamic Memory Rules

Rules are **not shipped inside the npm package**. They are fetched from a remote **rules registry** on first use and cached under `.unikit/memory/`:

- **Core** - five fixed ids always loaded: `code-style`, `design-principles`, `folders-structure`, `performance`, `testing`. Installed by `/unikit` during setup (and re-checked on every `update`)
- **Stack** - framework-specific, loaded on demand (UniTask, R3, NodeCanvas, Odin, DOTween, Zenject, …). You only get the rules matching your project's tech stack

The registry chain is: **primary** (custom URL from `init`, if any) → **official** (`NintendaDev/unikit-ai-rules`) → **bundled snapshot** shipped inside the npm tarball as last-resort fallback.

You are not limited to what the registry ships. Use `/unikit-memory` to generate a rule for **any** framework or library in your stack - it uses Context7 and web search to produce accurate, up-to-date rules you can start developing with immediately.

A `RULES_INDEX.md` file is auto-generated with descriptions and "Load when" triggers for each rule.

### MCP Servers

The wizard offers the engine bridges of your engine (any number) and the universal MCP servers; MCP servers are written into the settings file of agents that support MCP, a command-line bridge is not:

| Engine | Engine bridges (tick any number) | General |
|--------|---------------------------|---------|
| Unity | [Unity CLI](https://docs.unity.com/en-us/unity-cli) (checked by default, Unity 6000.0+, `unity` 1.4.0+, needs the `com.unity.pipeline` package 1.2.0+) · [Unity Biome CLI](https://github.com/german-krasnikov/unity-biome-mcp) (optional, Unity 6000.0+, the command line of Unity Biome, installed with `uv tool install`) · [Unity Biome MCP](https://github.com/german-krasnikov/unity-biome-mcp) (optional, Unity 6000.0+) · [Coplay Unity MCP](https://github.com/CoplayDev/unity-mcp) (optional, Unity 2021.3 LTS+) | [Context7](https://github.com/upstash/context7) · [GitHub MCP](https://github.com/github/github-mcp-server) (optional) · [Playwright MCP](https://github.com/microsoft/playwright-mcp) (optional) |
| Godot 4 / Godot 4 .NET | [Fennara Godot AI](https://github.com/fennaraOfficial/fennara-godot-ai) (checked by default, Godot 4.5+) · [GDAI Godot MCP](https://github.com/3ddelano/gdai-mcp-plugin-godot) (Godot 4.1+) · [Coding-Solo Godot MCP](https://github.com/Coding-Solo/godot-mcp) (no declared minimum) | [Context7](https://github.com/upstash/context7) · [GitHub MCP](https://github.com/github/github-mcp-server) (optional) · [Playwright MCP](https://github.com/microsoft/playwright-mcp) (optional) |
| Unreal Engine 5 | [ChiR24 Unreal MCP](https://github.com/ChiR24/Unreal_mcp) (Unreal Engine 5.0+) | [Context7](https://github.com/upstash/context7) · [GitHub MCP](https://github.com/github/github-mcp-server) (optional) · [Playwright MCP](https://github.com/microsoft/playwright-mcp) (optional) |

The versions are each vendor's own **floor**, and the default is not the most permissive choice: on Godot the checked bridge (Fennara) has the highest floor of the three, so a 4.3 project wants GDAI or Coding-Solo. UniKit AI reads your Unity version only for the detection labels of the two command lines (Unity CLI, Unity Biome CLI); Unity CLI is selected by default even when it is not detected. It does not check the floor of any other bridge — the bracket in the wizard is the whole warning you get.

Engine bridges give the agent real-time feedback - compilation errors, tests, logs - so it can fix issues without developer involvement. Context7 is used by `/unikit-memory` and other skills for up-to-date library documentation lookup. The GitHub MCP is unchecked by default and is used only by `/unikit-pr`; it reads a token from the `GITHUB_PAT` environment variable (see [Configuration](configuration.md)). The Playwright MCP is unchecked by default too: it lets the executing skills drive a browser, for example to check a Unity WebGL build or a Godot Web export, and it needs Node.js 20 or newer (see [Configuration](configuration.md#playwright)).

## Project Structure After Init

Example for a Unity project with Claude Code (full schema in [Configuration](configuration.md)):

```
your-game-project/
├── .claude/                      # Agent config dir (varies by agent)
│   ├── skills/                   # 39 skills (or fewer, per your Step 3 selection)
│   └── agents/                   # 8 subagents (sidecars, coordinators, workers)
├── .unikit/                      # UniKit AI working directory
│   ├── config.yaml               # User-editable config (language, workflow, git) - written by /unikit
│   ├── system/                   # Flat-rewritten on every init/update - never hand-edit
│   │   └── engine-bridges/       # BRIDGES.md and the rules tree of each selected bridge - exceptions, not capabilities
│   ├── bridge-notes/             # Your findings, one file per bridge - /unikit-bridge-trap writes, the installer only renames
│   ├── references/               # user/ and INDEX.md (/unikit-references)
│   ├── DESCRIPTION.md            # Project spec - generated by /unikit
│   ├── ARCHITECTURE.md           # Architecture guidelines - generated by /unikit-architecture
│   ├── architecture/             # Architecture topic files, listed in ARCHITECTURE.md - managed by /unikit-architecture
│   ├── RULES.md                  # Project-specific rules - managed by /unikit-rules
│   ├── rules/                    # Project rule topics, listed in RULES.md - managed by /unikit-rules
│   ├── ROADMAP.md                # Strategic roadmap - managed by /unikit-roadmap
│   ├── TODO.md                   # Task checklist - managed by /unikit-todo
│   ├── memory/                   # Dynamic memory (populated from the rules registry), per module
│   │   ├── RULES_INDEX.md        # Auto-generated rule index
│   │   ├── code/                 # core/ (always-loaded) + stack/ (on-demand, + references/)
│   │   └── gamedesign/           # core/ (domain knowledge) + library/ (studio slot) - only if the gd-* skills are installed
│   ├── code/                     # Dev-pipeline workspace
│   │   ├── plans/                # Feature plans - managed by /unikit-plan
│   │   ├── patches/               # Fix patches - created by /unikit-fix
│   │   └── researches/           # Discovery output - created by /unikit-explore
│   ├── gamedesign/                # GDD workspace (GAME.md, GD-IDS.yaml, systems/, flows/, ...) - created on first use (/unikit-gd-spec; balance/ and experiments/ may be created first by /unikit-gd-balance and /unikit-gd-experiment)
│   ├── skill-context/            # Skill overrides - /unikit-evolve, /unikit-skills-context
│   └── evolutions/                # Evolution logs - /unikit-evolve
├── AGENTS.md                     # Project structure map - generated by /unikit
├── .mcp.json                     # MCP config (Claude Code)
└── .unikit.json                  # UniKit AI installation config
```

## See Also

- [Best Practices](best-practices.md) - practical tips for working with the agent effectively
- [Development Workflow](workflow.md) - the full flow from explore to commit
- [Rules Registry](rules-registry.md) - how rules are fetched and cached
- [Configuration](configuration.md) - full `.unikit.json` and `.unikit/config.yaml` schema
