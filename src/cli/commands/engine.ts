import chalk from 'chalk';
import type inquirer from 'inquirer';
import { loadConfig, saveConfig } from '../../core/config.js';
import { getAllEngineIds, isKnownEngineId } from '../../core/engines.js';
import { discoverMcpServers, type DiscoveredServers } from '../../core/mcp.js';
import { catalogBridgeIds } from '../../core/bridges/selection.js';
import { getBridgeAdapter } from '../../core/bridges/adapter.js';
import { reconcileMcpSettings } from '../../core/mcp-reconcile.js';
import { createRegistry } from '../../core/registry/index.js';
import { approvedProviderIds } from '../../core/installer/provider-rule-sync.js';
import { RegistryUnreachableError, switchEngineCodeRules } from '../../core/installer/engine-switch-rules.js';
import {
  ENGINE_SET_LOG_COMPONENT, ENGINE_SET_MESSAGES, PROJECT_OUT_OF_DATE_HINT, PROJECT_OUT_OF_DATE_MESSAGE,
} from '../../core/constants-engine-set.js';
import { askEngineBridges } from '../wizard/prompts.js';
import { logInfo, logWarn } from '../../utils/log.js';
import { parseBridgesOption } from './engine-options.js';
import { EXIT, isProjectStale } from './rules.js';
import { runUpdateCommand } from './update.js';

// `unikit-ai engine set <id> [--bridges <ids>|none]` (DEC-007, DEC-021): the official engine switch.
// Order: validate → project → stale gate (8) → bridges (question or flag) → the code-rule catalogs of
// both engines and every fetch of the new rules (2, before any write) → settings entries of the
// previous bridges → `.unikit.json` → a normal `update` pass (skills, subagents, extensions and their
// replacements, grants, injections, bridge rules and notes, system files, the rules index).
// The old path — editing `.unikit.json` + `update` — is unchanged and keeps the bridge selection.

export interface EngineSetOptions {
  bridges?: string;
}

export interface EngineSetDeps {
  stdinTTY?: boolean;
  stdoutTTY?: boolean;
  prompt?: typeof inquirer.prompt;
  createRegistry?: typeof createRegistry;
}

function exitWithCode(code: number): never {
  process.exit(code);
}

async function loadPrompt(deps: EngineSetDeps): Promise<typeof inquirer.prompt> {
  return deps.prompt ?? (await import('inquirer')).default.prompt;
}

/** The settings entries the previous selection may have written: universal servers + MCP-kind bridges. */
function storedSettingsCodes(
  universal: Record<string, string>,
  selected: Record<string, string>,
  previousCatalog: DiscoveredServers,
): Record<string, string> {
  const codes: Record<string, string> = { ...universal };
  for (const [id, code] of Object.entries(selected)) {
    const server = previousCatalog.get(id);
    // A bridge of kind cli never had an entry; removing by its code could take somebody else's
    // entry with the same name (`unity`). An id the previous catalog does not know is left alone too.
    if (!server || !getBridgeAdapter(server.kind).registersInSettings) continue;
    codes[id] = code;
  }
  return codes;
}

export async function runEngineSetCommand(
  projectDir: string,
  engineId: string,
  options: EngineSetOptions = {},
  deps: EngineSetDeps = {},
): Promise<void> {
  const next = engineId.trim();
  if (!isKnownEngineId(next)) {
    console.error(chalk.red(ENGINE_SET_MESSAGES.unknownEngine(engineId, getAllEngineIds())));
    exitWithCode(EXIT.INVALID_ARGS);
  }

  const config = await loadConfig(projectDir);
  if (!config) {
    console.error(chalk.red(ENGINE_SET_MESSAGES.notAProject));
    exitWithCode(EXIT.NOT_FOUND);
  }

  if (await isProjectStale(projectDir, config)) {
    console.error(chalk.red(PROJECT_OUT_OF_DATE_MESSAGE));
    console.error(chalk.yellow(PROJECT_OUT_OF_DATE_HINT));
    exitWithCode(EXIT.PROJECT_OUT_OF_DATE);
  }

  const previous = config.engine;
  if (previous === next) {
    console.log(ENGINE_SET_MESSAGES.alreadyOnEngine(next));
    return;
  }

  const nextCatalog = await discoverMcpServers(next);
  const nextBridgeIds = [...catalogBridgeIds(nextCatalog)];
  let previousCatalog: DiscoveredServers = new Map();
  if (isKnownEngineId(previous)) {
    try {
      previousCatalog = await discoverMcpServers(previous);
    } catch {
      logWarn(ENGINE_SET_LOG_COMPONENT, ENGINE_SET_MESSAGES.previousEngineUnknown(previous));
    }
  } else {
    logWarn(ENGINE_SET_LOG_COMPONENT, ENGINE_SET_MESSAGES.previousEngineUnknown(previous));
  }

  // Bridges of the new engine.
  let bridgeIds: string[];
  if (options.bridges !== undefined) {
    const parsed = parseBridgesOption(options.bridges, nextBridgeIds);
    if (!parsed.ok) {
      console.error(chalk.red(parsed.error));
      exitWithCode(EXIT.INVALID_ARGS);
    }
    bridgeIds = parsed.ids;
  } else if (nextBridgeIds.length === 0) {
    bridgeIds = [];
  } else {
    const interactive = Boolean(deps.stdinTTY ?? process.stdin.isTTY) && Boolean(deps.stdoutTTY ?? process.stdout.isTTY);
    if (!interactive) {
      console.error(chalk.red(ENGINE_SET_MESSAGES.bridgesNeedFlag));
      exitWithCode(EXIT.INVALID_ARGS);
    }
    // godot ↔ godot-net share a bridge folder: the bridges both engines have stay pre-checked.
    const carried = Object.keys(config.engineBridges.selected).filter(id => nextBridgeIds.includes(id));
    bridgeIds = await askEngineBridges(
      { engineId: next, discoveredServers: nextCatalog, existingBridges: carried.length ? carried : null, projectDir },
      await loadPrompt(deps),
    );
  }
  logInfo(ENGINE_SET_LOG_COMPONENT, ENGINE_SET_MESSAGES.selectedBridges(bridgeIds));

  // Code rules: every registry read happens inside, before its first write (exit 2 leaves the disk as it was).
  const makeRegistry = deps.createRegistry ?? createRegistry;
  const previousRegistry = makeRegistry(config.rulesRegistry, previous);
  const nextRegistry = makeRegistry(config.rulesRegistry, next);
  const skipIds = new Set<string>([...approvedProviderIds(config), ...catalogBridgeIds(previousCatalog), ...nextBridgeIds]);
  let report;
  try {
    report = await switchEngineCodeRules({
      projectDir, config, previousRegistry, nextRegistry, previousEngineId: previous, nextEngineId: next, skipIds,
    });
  } catch (error) {
    if (error instanceof RegistryUnreachableError) {
      console.error(chalk.red(ENGINE_SET_MESSAGES.registryUnreachable));
      exitWithCode(EXIT.NETWORK_ERROR);
    }
    throw error;
  }

  // Settings entries of the previous bridges (RISK-005): `update` keeps the selection on purpose,
  // so the official switch removes them itself, from a snapshot without the cli-kind bridges.
  const storedCodes = storedSettingsCodes(config.mcp.servers, config.engineBridges.selected, previousCatalog);
  const nextSelected: Record<string, string> = {};
  for (const id of bridgeIds) {
    const server = nextCatalog.get(id);
    if (server) nextSelected[id] = server.code;
  }
  const enabledIds = [...Object.keys(config.mcp.servers), ...Object.keys(nextSelected)];
  logInfo(ENGINE_SET_LOG_COMPONENT, ENGINE_SET_MESSAGES.mcpSnapshot(Object.values(storedCodes)));
  await reconcileMcpSettings(projectDir, nextCatalog, enabledIds, config.agents.map(agent => agent.id), config, storedCodes);

  config.engine = next;
  config.engineBridges.selected = nextSelected;
  await saveConfig(projectDir, config);
  console.log(ENGINE_SET_MESSAGES.done(
    previous, next, bridgeIds, report.refetched.length, report.removed.length,
    report.keptModified.length + report.keptUnverified.length,
  ));

  await runUpdateCommand(projectDir, { skipNew: true }, {
    stdinTTY: deps.stdinTTY, stdoutTTY: deps.stdoutTTY, prompt: deps.prompt, createRegistry: deps.createRegistry,
  });
}

export async function engineSetCommand(engineId: string, options: EngineSetOptions): Promise<void> {
  await runEngineSetCommand(process.cwd(), engineId, options);
}
