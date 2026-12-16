// Code rules of the project under a new engine (`unikit-ai engine set`, DEC-021 step 4).
//
// A rule installed from the registry is fetched again for the new engine WITHOUT a version check:
// today a rule with the same id and version on both engines keeps the text of the previous engine
// (RISK-004), and no mode of `syncRulesState` says otherwise (`replace` overwrites local edits and
// touches `local` rules). A file with local edits stays, with a WARN; a rule the new engine does not
// have goes, with the reference files no remaining rule lists; `source: local` and bridge rules are
// not touched; `gamedesign` is not engine-partitioned and is not changed.
//
// Every registry read happens BEFORE the first write: a network failure in the middle must not leave
// overwritten files under old hashes (the next run would read them as local edits). The config is
// mutated in place and NOT saved; the index is rebuilt by the `update` pass that follows.

import path from 'path';
import type { UniKitConfig, InstalledRuleEntry } from '../config.js';
import { getModuleTier } from '../config.js';
import { CODE_MODULE_ID, REFERENCES_DIR_NAME, moduleTierDir, type Tier } from '../constants.js';
import { getModule } from '../modules.js';
import type { ChainedRegistry } from '../registry/index.js';
import type { FetchedReference, FetchedRule, RegistryRule } from '../registry/manifest-types.js';
import { manifestEngineIds } from '../registry/validator.js';
import { fileExists, readTextFile, removeFile, writeTextFile } from '../../utils/fs.js';
import { logInfo, logWarn } from '../../utils/log.js';
import { computeContentHash } from './shared.js';
import {
  ENGINE_SET_MESSAGES,
  ENGINE_SWITCH_RULE_EXTENSION as RULE_FILE_EXTENSION,
  ENGINE_SWITCH_RULES_LOG_COMPONENT,
  REGISTRY_UNREACHABLE_ERROR_NAME,
} from '../constants-engine-set.js';

/** The registry did not answer; thrown before any write, so nothing on disk has changed. */
export class RegistryUnreachableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = REGISTRY_UNREACHABLE_ERROR_NAME;
  }
}

export interface EngineSwitchRulesInput {
  projectDir: string;
  /** Mutated in place: config.rules.installed.modules.code.* */
  config: UniKitConfig;
  /** createRegistry(config.rulesRegistry, previousEngine) */
  previousRegistry: ChainedRegistry;
  /** createRegistry(config.rulesRegistry, nextEngine) */
  nextRegistry: ChainedRegistry;
  previousEngineId: string;
  nextEngineId: string;
  /** Bridge rules: approvedProviderIds(config) ∪ the bridge ids of both catalogs — `update` owns them. */
  skipIds: ReadonlySet<string>;
}

export interface EngineSwitchRulesReport {
  refetched: string[];
  removed: string[];
  keptModified: string[];
  keptUnverified: string[];
  engineMissing: boolean;
}

interface PlannedAction {
  tier: Tier;
  entry: InstalledRuleEntry;
  next: RegistryRule | null;
  fetched?: FetchedRule;
  refs?: FetchedReference[];
}

export async function switchEngineCodeRules(input: EngineSwitchRulesInput): Promise<EngineSwitchRulesReport> {
  const { projectDir, config, previousRegistry, nextRegistry, previousEngineId, nextEngineId, skipIds } = input;
  const report: EngineSwitchRulesReport = { refetched: [], removed: [], keptModified: [], keptUnverified: [], engineMissing: false };

  const manifest = await nextRegistry.fetchModuleManifest(CODE_MODULE_ID);
  if (!manifest) throw new RegistryUnreachableError(ENGINE_SET_MESSAGES.manifestUnreachable);
  if (!manifestEngineIds(manifest).includes(nextEngineId)) {
    logWarn(ENGINE_SWITCH_RULES_LOG_COMPONENT, ENGINE_SET_MESSAGES.ruleEngineMissing(nextEngineId));
    report.engineMissing = true;
    return report;
  }

  const previousManifest = await previousRegistry.fetchModuleManifest(CODE_MODULE_ID).catch(() => null);
  if (!previousManifest) {
    logInfo(ENGINE_SWITCH_RULES_LOG_COMPONENT, ENGINE_SET_MESSAGES.previousCatalogUnavailable(previousEngineId));
  }

  const tiers = (getModule(CODE_MODULE_ID)?.tiers ?? []) as readonly Tier[];
  const actions: PlannedAction[] = [];
  const prevRowsByTier = new Map<Tier, RegistryRule[]>();
  const nextRowsByTier = new Map<Tier, RegistryRule[]>();

  // Decide what happens to every managed entry.
  for (const tier of tiers) {
    const nextRows = nextRegistry.getModuleRules(CODE_MODULE_ID, tier);
    const prevRows = previousManifest ? previousRegistry.getModuleRules(CODE_MODULE_ID, tier) : [];
    nextRowsByTier.set(tier, nextRows);
    prevRowsByTier.set(tier, prevRows);
    const state = getModuleTier(config, CODE_MODULE_ID, tier);

    for (const entry of state) {
      if (entry.source === 'local' || skipIds.has(entry.name)) continue;
      const diskPath = path.join(moduleTierDir(projectDir, CODE_MODULE_ID, tier), `${entry.name}${RULE_FILE_EXTENSION}`);
      const diskText = await readTextFile(diskPath);
      const diskHash = diskText === null ? null : computeContentHash(diskText);
      if (diskHash !== null && !entry.installed_hash) {
        report.keptUnverified.push(entry.name);
        logWarn(ENGINE_SWITCH_RULES_LOG_COMPONENT, ENGINE_SET_MESSAGES.ruleKeptUnverified(entry.name));
        continue;
      }
      if (diskHash !== null && diskHash !== entry.installed_hash) {
        report.keptModified.push(entry.name);
        logWarn(ENGINE_SWITCH_RULES_LOG_COMPONENT, ENGINE_SET_MESSAGES.ruleKeptLocalMod(entry.name));
        continue;
      }
      actions.push({ tier, entry, next: nextRows.find(row => row.id === entry.name) ?? null });
    }
  }

  // Fetch phase: every registry read before the first write.
  for (const action of actions) {
    if (!action.next) continue;
    const fetched = await nextRegistry.fetchRule(CODE_MODULE_ID, nextEngineId, action.tier, action.next.id);
    if (!fetched) throw new RegistryUnreachableError(ENGINE_SET_MESSAGES.ruleUnreachable(action.next.id));
    action.fetched = fetched;
    action.refs = action.next.references?.length
      ? await nextRegistry.fetchReferences(CODE_MODULE_ID, nextEngineId, action.tier, action.next.id, action.next.references)
      : [];
  }

  // Write phase.
  for (const action of actions) {
    const tierDir = moduleTierDir(projectDir, CODE_MODULE_ID, action.tier);
    const rulePath = path.join(tierDir, `${action.entry.name}${RULE_FILE_EXTENSION}`);
    if (action.next && action.fetched) {
      await writeTextFile(rulePath, action.fetched.content);
      for (const ref of action.refs ?? []) {
        await writeTextFile(path.join(tierDir, REFERENCES_DIR_NAME, ref.filename), ref.content);
      }
      action.entry.source = 'registry';
      action.entry.version = action.next.version;
      action.entry.installed_hash = computeContentHash(action.fetched.content);
      action.entry.origin = nextRegistry.getResolvedOriginForRule(CODE_MODULE_ID, action.tier, action.next.id) ?? undefined;
      report.refetched.push(action.entry.name);
    } else {
      if (await fileExists(rulePath)) await removeFile(rulePath);
      const state = getModuleTier(config, CODE_MODULE_ID, action.tier);
      const index = state.indexOf(action.entry);
      if (index !== -1) state.splice(index, 1);
      report.removed.push(action.entry.name);
    }
  }

  // Reference files of the previous rule that the new one (and no remaining rule) lists any more.
  for (const tier of tiers) {
    const tierActions = actions.filter(action => action.tier === tier);
    if (tierActions.length === 0) continue;
    const prevRows = prevRowsByTier.get(tier) ?? [];
    const nextRows = nextRowsByTier.get(tier) ?? [];
    const remaining = new Set(getModuleTier(config, CODE_MODULE_ID, tier).map(entry => entry.name));
    const stillListed = new Set<string>();
    for (const row of nextRows) {
      if (remaining.has(row.id)) for (const ref of row.references ?? []) stillListed.add(ref);
    }
    const refsDir = path.join(moduleTierDir(projectDir, CODE_MODULE_ID, tier), REFERENCES_DIR_NAME);
    for (const action of tierActions) {
      const oldRefs = prevRows.find(row => row.id === action.entry.name)?.references ?? [];
      const newRefs = new Set(action.next?.references ?? []);
      for (const ref of oldRefs) {
        if (newRefs.has(ref) || stillListed.has(ref)) continue;
        const refPath = path.join(refsDir, ref);
        if (await fileExists(refPath)) await removeFile(refPath);
      }
    }
  }

  logInfo(
    ENGINE_SWITCH_RULES_LOG_COMPONENT,
    ENGINE_SET_MESSAGES.rulesSummary(nextEngineId, report.refetched.length, report.removed.length, report.keptModified.length, report.keptUnverified.length),
  );
  return report;
}
