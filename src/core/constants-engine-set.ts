// `unikit-ai engine set <id>` (DEC-007, DEC-021): every text and name of the command, of the
// `--bridges` parser and of the code-rule switch. Split out of `constants.ts`, which sits at the
// Part 7i ceiling; NOT re-exported from it — consumers import `./constants-engine-set.js` directly.
// The golden-guard #1 Part C exclusion is by FILE NAME and this file does not match it — no module
// id, tier path or modules registry file name is spelled out here.

export const ENGINE_SET_LOG_COMPONENT = 'engine-set';
export const ENGINE_SWITCH_RULES_LOG_COMPONENT = 'engine-switch-rules';
export const ENGINE_GROUP_DESCRIPTION = 'Engine of the project';
export const ENGINE_SET_DESCRIPTION = 'Switch the project to another engine: bridges, code rules, skills, then a normal update';
export const ENGINE_SET_BRIDGES_DESCRIPTION = 'Bridges of the new engine: comma-separated ids, or none (required without a terminal)';
/** The `--bridges` value that selects no bridge. */
export const BRIDGES_NONE = 'none';
/** Separator of the `--bridges` list. */
export const BRIDGES_SEPARATOR = ',';
/** Extension of an installed rule file under `.unikit/memory/<module>/<tier>/`. */
export const ENGINE_SWITCH_RULE_EXTENSION = '.md';
/** Name of the error the rule switch throws before any write when the registry does not answer. */
export const REGISTRY_UNREACHABLE_ERROR_NAME = 'RegistryUnreachableError';

/** Exit code 8 — the same two lines `rules *` print (`assertProjectMigrated`). */
export const PROJECT_OUT_OF_DATE_MESSAGE = 'Project is out of date';
export const PROJECT_OUT_OF_DATE_HINT = 'Run `unikit-ai update` in the current project folder first, then retry.';

export const ENGINE_SET_MESSAGES = {
  // parseBridgesOption
  bridgesEmptyItem: '--bridges has an empty item',
  bridgesNoneMixed: '--bridges none cannot be combined with bridge ids',
  bridgesUnknown: (id: string, known: readonly string[]) => `unknown bridge "${id}" for this engine; known: ${known.length ? known.join(', ') : 'none'}`,
  // switchEngineCodeRules
  ruleKeptLocalMod: (id: string) => `rule "${id}" has local changes — kept as it is; reinstall with \`unikit-ai rules install ${id} --force\``,
  ruleKeptUnverified: (id: string) => `rule "${id}" has no recorded hash — kept as it is; reinstall with \`unikit-ai rules install ${id} --force\``,
  ruleFileMissing: (id: string) => `rule "${id}": file deleted — not fetched again; the update pass drops its entry`,
  ruleEngineMissing: (engine: string) => `the registry has no rules for engine "${engine}" — installed code rules left as they are`,
  previousCatalogUnavailable: (engine: string) => `previous engine "${engine}": rules catalog unavailable — its reference files are kept`,
  rulesSummary: (engine: string, refetched: number, removed: number, keptModified: number, keptUnverified: number) =>
    `code rules for ${engine}: refetched=${refetched} removed=${removed} kept-modified=${keptModified} kept-unverified=${keptUnverified}`,
  registryUnreachable: 'Rules registry unreachable — the engine was not changed.',
  ruleUnreachable: (id: string) => `rule "${id}" could not be fetched`,
  manifestUnreachable: 'code module manifest could not be fetched',
  // the command
  unknownEngine: (id: string, known: readonly string[]) => `Unknown engine "${id}". Known: ${known.join(', ')}`,
  notAProject: 'Not a UniKit project. Run `unikit-ai init` first.',
  alreadyOnEngine: (id: string) => `Engine is already ${id}.`,
  previousEngineUnknown: (id: string) => `previous engine "${id}" is not known to this build — its bridges are not looked up`,
  bridgesNeedFlag: 'Choose the bridges of the new engine with --bridges <id,id> or --bridges none (no terminal to ask in).',
  selectedBridges: (ids: readonly string[]) => `bridges selected: ${ids.join(', ') || 'none'}`,
  mcpSnapshot: (codes: readonly string[]) => `settings entries to remove when not selected: ${codes.join(', ') || 'none'}`,
  done: (from: string, to: string, bridges: readonly string[], refetched: number, removed: number, kept: number) =>
    `Engine: ${from} → ${to}. Bridges: ${bridges.join(', ') || 'none'}. Code rules: ${refetched} refetched, ${removed} removed, ${kept} kept.`,
} as const;
