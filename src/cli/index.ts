import path from 'path';
import { pathToFileURL } from 'url';
import { Command } from 'commander';
import { initCommand } from './commands/init.js';
import { updateCommand } from './commands/update.js';
import { selfUpdateCommand } from './commands/self-update.js';
import {
  extensionAddCommand, extensionRemoveCommand,
  extensionListCommand, extensionUpdateCommand,
} from './commands/extension.js';
import { extensionSelectCommand } from './commands/extension-select.js';
import { collectNameList } from './commands/extension-options.js';
import {
  rulesListCommand, rulesShowCommand, rulesInstallCommand,
  rulesSyncCommand, rulesStatusCommand,
  rulesRegistryShowCommand, rulesRegistrySetCommand,
  rulesRegistryResetCommand, rulesRegistryInitCommand,
  rulesRegistryMigrateCommand, rulesRegistryStatusCommand,
} from './commands/rules.js';
import {
  genresListCommand, genresShowCommand, genresInstallCommand,
} from './commands/genres.js';
import { engineSetCommand } from './commands/engine.js';
import { configGetCommand, configSetCommand, configUnsetCommand, exitOnArgumentError } from './commands/config.js';
import { configListCommand } from './commands/config-list.js';
import { configEditCommand } from './commands/config-edit.js';
import {
  CONFIG_GROUP_DESCRIPTION, CONFIG_GET_DESCRIPTION, CONFIG_LIST_DESCRIPTION, CONFIG_SET_DESCRIPTION,
  CONFIG_UNSET_DESCRIPTION, CONFIG_PROJECT_FLAG_DESCRIPTION, CONFIG_GLOBAL_FLAG_DESCRIPTION,
  CONFIG_JSON_FLAG_DESCRIPTION, CONFIG_EDIT_DESCRIPTION,
} from '../core/constants-config.js';
import {
  ENGINE_GROUP_DESCRIPTION, ENGINE_SET_BRIDGES_DESCRIPTION, ENGINE_SET_DESCRIPTION,
} from '../core/constants-engine-set.js';
import { getCurrentVersion, loadConfig } from '../core/config.js';
import { loadAllExtensions } from '../core/extensions.js';
import { setVerbose } from '../utils/log.js';

const program = new Command();

program
  .name('unikit-ai')
  .description('CLI tool for installing AI agent skills and knowledge base rules for game development projects')
  .version(getCurrentVersion())
  .option('--verbose', 'Enable verbose logging')
  .hook('preAction', () => {
    if (program.opts().verbose) {
      setVerbose(true);
    }
  });

program
  .command('init')
  .description('Initialize UniKit in current project')
  .action(initCommand);

program
  .command('update')
  .description('Update installed skills, agents, and rules to latest version')
  .option('--force', 'Force clean reinstall of currently installed skills and force-refresh every installed rule from registry')
  .option('--install-new', 'Install skills newly added to the package, and undecided items of installed extensions, non-interactively (skips the prompt). Overridden by --skip-new.')
  .option('--skip-new', 'Force-skip skills newly added to the package and undecided items of installed extensions; overrides --install-new and suppresses the interactive prompt')
  .action(updateCommand);

program
  .command('self-update')
  .description('Update the unikit-ai CLI itself to the latest version from npm')
  .action(selfUpdateCommand);

const ext = program
  .command('extension')
  .description('Manage extensions');

// Flags shared by `extension add` and `extension select`: they only ever switch items off.
const SKIP_SKILLS_DESCRIPTION = 'Do not install these skills (comma-separated names or manifest paths; repeatable)';
const SKIP_SUBAGENTS_DESCRIPTION = 'Do not install these subagents (comma-separated names or manifest paths; repeatable)';
const SKIP_MCP_DESCRIPTION = 'Do not install these MCP servers (comma-separated keys; repeatable)';

ext
  .command('add <source>')
  .description('Install an extension from local path, git URL, or GitHub shorthand')
  .option('--skip-skills <names>', SKIP_SKILLS_DESCRIPTION, collectNameList, [])
  .option('--skip-subagents <names>', SKIP_SUBAGENTS_DESCRIPTION, collectNameList, [])
  .option('--skip-mcp <keys>', SKIP_MCP_DESCRIPTION, collectNameList, [])
  .option('--install-new', 'Install the items of an installed extension that have no decision yet (without a prompt)')
  .option('--skip-new', 'Leave the undecided items of an installed extension uninstalled; overrides --install-new and suppresses the prompt')
  .option('-y, --yes', 'Do not ask: install everything that is not skipped (an installed extension keeps its previous choices)')
  .action(extensionAddCommand);

ext
  .command('remove <name>')
  .description('Remove an installed extension')
  .action(extensionRemoveCommand);

ext
  .command('list')
  .description('List installed extensions')
  .action(extensionListCommand);

ext
  .command('update')
  .description('Check and update extensions from their sources')
  .option('--force', 'Force reinstall even if version unchanged')
  .option('--install-new', 'Install the items of installed extensions that have no decision yet (without a prompt). Overridden by --skip-new.')
  .option('--skip-new', 'Leave the undecided items uninstalled; overrides --install-new and suppresses the prompt')
  .action(extensionUpdateCommand);

ext
  .command('select <name>')
  .description('Choose which skills, subagents and MCP servers of an installed extension are installed (menu in a terminal, flags otherwise)')
  .option('--skip-skills <names>', SKIP_SKILLS_DESCRIPTION, collectNameList, [])
  .option('--skip-subagents <names>', SKIP_SUBAGENTS_DESCRIPTION, collectNameList, [])
  .option('--skip-mcp <keys>', SKIP_MCP_DESCRIPTION, collectNameList, [])
  .option('--install-new', 'Install the items that have no decision yet')
  .option('--skip-new', 'Leave the undecided items uninstalled (no prompt)')
  .option('-y, --yes', 'Do not ask; combine with --skip-* or --install-new')
  .action(extensionSelectCommand);

// --- Rules commands ---

const rules = program
  .command('rules')
  .description('Manage knowledge base rules');

rules
  .command('list')
  .description('List available rules from registry (all modules as blocks by default; scope with --module)')
  .option('--json', 'Output as JSON')
  .option('--engine <id>', 'Override engine')
  .option('--module <module>', 'Scope to a single knowledge module (default: all modules)')
  .action(rulesListCommand);

rules
  .command('show <id>')
  .description('Preview a rule from registry (searches all modules by default)')
  .option('--references', 'Include reference files')
  .option('--module <module>', 'Scope the search to a single knowledge module (default: module-agnostic — search all)')
  .action(rulesShowCommand);

rules
  .command('install [ids...]')
  .description('Install rules from the registry. Bare (no args) prints help. The "defaults" keyword bootstraps every module whose skills are installed (code: the always-tagged core set; gamedesign: all core+library rules) — the bootstrap used by /unikit Step 9.2. One or more ids install those specific rules (code module by default) and print an aggregated report.')
  .option('--force', 'Re-fetch and overwrite rules that are already installed')
  .option('--module <module>', 'Scope to a knowledge module (default: "code")')
  .action((ids: string[], options: { force?: boolean; module?: string }) => rulesInstallCommand(ids, options));

rules
  .command('sync')
  .description('Reconcile disk state with config and regenerate RULES_INDEX.md')
  .option('--replace', 'Overwrite locally-modified rule files and re-fetch registry-sourced rules at the same version')
  .option('--prune', 'Remove obsolete stack rules that vanished from the registry manifest')
  .action(rulesSyncCommand);

rules
  .command('status')
  .description('Show installed rules and their sources')
  .option('--json', 'Output as JSON')
  .option('--check-updates', 'Check for available updates')
  .option('--module <module>', 'Scope to a knowledge module (default: all modules)')
  .action(rulesStatusCommand);

// Nested `registry` command group: show / set / reset / init.
//
// Bare `rules registry` is an alias for `rules registry show` via
// `registry.action(...)`. Running `--help` on the group still lists all four
// subcommands, matching npm-style nesting (`npm run`, `npm config get` ...).
//
// Commander quirk: declaring the same flag (`--json`) on both the parent
// and a subcommand causes commander to drop the flag on both sides when a
// nested call like `rules registry show --json` is parsed. To keep
// `rules registry --json` working as an alias AND `rules registry show --json`
// working on its own, the parent `registry` action does NOT register `--json`
// as a commander option — it peeks at `process.argv` directly, which is safe
// because the action only fires when no subcommand was matched.

const registryCmd = rules
  .command('registry')
  .description('Manage the rules registry URL (nested subcommands: show, set, reset, init, migrate, status). Bare invocation is an alias for `rules registry show`; pass `--json` for JSON output.')
  .allowUnknownOption(true)
  .action(() => {
    const wantsJson = process.argv.includes('--json');
    return rulesRegistryShowCommand({ json: wantsJson });
  });

registryCmd
  .command('show')
  .description('Print the current registry URL and kind')
  .option('--json', 'Output as JSON')
  .action(rulesRegistryShowCommand);

registryCmd
  .command('set <url>')
  .description('Set the rules registry URL. Does NOT sync rules — run `unikit-ai rules sync` afterwards when you want to pull content.')
  .option('--json', 'Output as JSON')
  .action(rulesRegistrySetCommand);

registryCmd
  .command('reset')
  .description('Reset the rules registry to the default (official). Does NOT sync rules.')
  .option('--json', 'Output as JSON')
  .action(rulesRegistryResetCommand);

registryCmd
  .command('init [path]')
  .description('Scaffold a new local rules registry at the target path')
  .action(rulesRegistryInitCommand);

registryCmd
  .command('migrate [path]')
  .description('Migrate a local rules registry on disk from schema:1 to schema:2 (idempotent). Targets the given path, or the configured registry when it is local. Remote registries cannot be migrated.')
  .action(rulesRegistryMigrateCommand);

registryCmd
  .command('status [target]')
  .description('Report a registry\'s physical schema and whether the CLI can migrate/write it (distinct from `rules status`, which lists installed project rules). Defaults to the configured registry.')
  .option('--json', 'Output as JSON')
  .action((target: string | undefined, options: { json?: boolean }) => rulesRegistryStatusCommand(target, options));

// --- Genres commands ---
//
// A bundled, read-only genre-profile catalog (no registry, no network). The
// profiles seed GDD authoring; `unikit-gd-spec` drives `genres install` (the
// user does not type it). Exit codes are a subset of `rules`: 0/1/3.

const genres = program
  .command('genres')
  .description('Manage bundled read-only genre profiles (seed GDD authoring)');

genres
  .command('list')
  .description('List the bundled genre profiles (with an installed marker)')
  .option('--json', 'Output as JSON')
  .action(genresListCommand);

genres
  .command('show <id>')
  .description('Print a single genre profile (accepts an id or alias)')
  .option('--json', 'Output as JSON')
  .action(genresShowCommand);

genres
  .command('install [ids...]')
  .description('Install one or more genre profiles into .unikit/system/gamedesign/genres/ (by id or alias; idempotent)')
  .option('--force', 'Re-copy profiles that are already installed')
  .action((ids: string[], options: { force?: boolean }) => genresInstallCommand(ids, options));

// --- Engine commands ---
//
// `engine set <id>` switches the project to another engine (DEC-007, DEC-021): bridges, code rules,
// then a normal update. Exit codes are a subset of `rules`: 0/1/2/3/8.

const engine = program.command('engine').description(ENGINE_GROUP_DESCRIPTION);
engine.command('set <id>')
  .description(ENGINE_SET_DESCRIPTION)
  .option('--bridges <ids>', ENGINE_SET_BRIDGES_DESCRIPTION)
  .action((id: string, options: { bridges?: string }) => engineSetCommand(id, options));

// --- Config commands ---
//
// The project file `.unikit/config.yaml` over the global file `~/.unikit/config.yaml` (DEC-011…DEC-024).
// The flags live on the subcommands only (no parent/subcommand flag quirk). Exit codes: 0/1/3/4/5.
// An extra argument or an unknown option (a value `-5` written before `--`) exits 3, not 1.

const cfg = program.command('config').description(CONFIG_GROUP_DESCRIPTION);
const configCommand = (spec: string) => cfg.command(spec).allowExcessArguments(false).exitOverride(exitOnArgumentError);
configCommand('get <key>')
  .description(CONFIG_GET_DESCRIPTION)
  .option('--project', CONFIG_PROJECT_FLAG_DESCRIPTION)
  .option('--global', CONFIG_GLOBAL_FLAG_DESCRIPTION)
  .option('--json', CONFIG_JSON_FLAG_DESCRIPTION)
  .action(configGetCommand);
configCommand('list')
  .description(CONFIG_LIST_DESCRIPTION)
  .option('--project', CONFIG_PROJECT_FLAG_DESCRIPTION)
  .option('--global', CONFIG_GLOBAL_FLAG_DESCRIPTION)
  .option('--json', CONFIG_JSON_FLAG_DESCRIPTION)
  .action(configListCommand);
configCommand('set <key> <value>')
  .description(CONFIG_SET_DESCRIPTION)
  .option('--project', CONFIG_PROJECT_FLAG_DESCRIPTION)
  .option('--global', CONFIG_GLOBAL_FLAG_DESCRIPTION)
  .action(configSetCommand);
configCommand('unset <key>')
  .description(CONFIG_UNSET_DESCRIPTION)
  .option('--project', CONFIG_PROJECT_FLAG_DESCRIPTION)
  .option('--global', CONFIG_GLOBAL_FLAG_DESCRIPTION)
  .action(configUnsetCommand);
configCommand('edit')
  .description(CONFIG_EDIT_DESCRIPTION)
  .option('--project', CONFIG_PROJECT_FLAG_DESCRIPTION)
  .option('--global', CONFIG_GLOBAL_FLAG_DESCRIPTION)
  .action(configEditCommand);

async function loadExtensionCommands(): Promise<void> {
  try {
    const projectDir = process.cwd();
    const config = await loadConfig(projectDir);
    if (!config?.extensions?.length) return;

    const registeredNames = config.extensions.map(e => e.name);
    const extensions = await loadAllExtensions(projectDir, registeredNames);
    for (const { dir, manifest } of extensions) {
      if (!manifest.commands?.length) continue;
      for (const cmd of manifest.commands) {
        try {
          const moduleUrl = pathToFileURL(path.join(dir, cmd.module)).href;
          const mod = await import(moduleUrl);
          if (typeof mod.register === 'function') {
            mod.register(program);
          }
        } catch (err) {
          console.error(`Warning: Failed to load command "${cmd.name}" from extension "${manifest.name}": ${(err as Error).message}`);
        }
      }
    }
  } catch (err) {
    console.error(`Warning: Failed to load extension commands: ${(err as Error).message}`);
  }
}

await loadExtensionCommands();
program.parse();
