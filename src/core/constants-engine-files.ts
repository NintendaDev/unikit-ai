// Engine files of a skill: the `engines/<engine id>/` folder of a skill source, laid over the skill
// root at install time, and the `<!-- unikit:engines … -->` blocks of its texts.
//
// Split out of `constants.ts` for the same mechanical reason as `constants-template.ts`: that file
// sits at the Part 7i ceiling (`SIZE_LIMIT=500` over `src/core/*.ts`). It is NOT re-exported from
// `constants.ts`; consumers import `./constants-engine-files.js` directly. A leaf of the import graph.
//
// The golden-guard #1 Part C exclusion is by FILE NAME and this file does not match it — no module
// id, tier path or modules registry file name is spelled out here.

/** The folder of a skill source that holds its engine files, one subfolder per engine id. */
export const ENGINES_DIR_NAME = 'engines';
/** Start of an engine-block marker; the rest of the line is `<ids> -->`. */
export const ENGINE_BLOCK_START_FRAGMENT = '<!-- unikit:engines ';
/** The closing marker of an engine block (its own, so it nests with the agent blocks). */
export const ENGINE_BLOCK_END_MARKER = '<!-- unikit:engines-end -->';
/** Prefix that turns an engine id of a block into an exclusion. */
export const ENGINE_BLOCK_EXCLUDE_PREFIX = '!';
/** Separator of the engine ids of a block. */
export const ENGINE_BLOCK_ID_SEPARATOR = ',';
export const ENGINE_FILES_LOG_COMPONENT = 'engine-files';
export const ENGINE_FILTER_LOG_COMPONENT = 'engine-filter';
/** Value the journal prints when no engine is known. */
export const ENGINE_NONE_LABEL = 'none';
/** Value the filter summary prints when no engine is known. */
export const ENGINE_FILTER_NO_ENGINE_LABEL = 'no engine';

/** Every text of the engine-file layer: plain strings and formatters, as PROVIDER_RULE_MESSAGES. */
export const ENGINE_FILES_MESSAGES = {
  /** One WARN line per skill per process (REQ-004). */
  missing: (skill: string, paths: readonly string[], engine: string) => `${skill}: no ${paths.join(', ')} for ${engine}`,
  plan: (skill: string, engine: string, files: number, own: number, parent: number, base: number, missing: number) =>
    `plan ${skill} engine=${engine} files=${files} engine=${own} parent=${parent} base=${base} missing=${missing}`,
  treeWritten: (skill: string, files: number, engine: string) => `skill tree ${skill}: ${files} file(s) written (engine=${engine})`,
  unreadable: (skill: string, rel: string) => `skill tree ${skill}: cannot read ${rel} — install stopped instead of writing an empty file`,
} as const;

/** Texts of the engine-block filter; `line` counts from 1 after the frontmatter. */
export const ENGINE_FILTER_MESSAGES = {
  inline: (line: number) => `engine-filter: inline engine marker at line ${line} — a marker must stand on a line of its own`,
  emptyList: (line: number) => `engine-filter: empty engine list at line ${line}`,
  mixed: (line: number) => `engine-filter: block at line ${line} mixes included and excluded engines`,
  nested: (line: number) => `engine-filter: nested engine block at line ${line}`,
  endWithoutStart: (line: number) => `engine-filter: engine block end without a start at line ${line}`,
  unclosed: (line: number) => `engine-filter: unclosed engine block opened at line ${line}`,
  summary: (kept: number, dropped: number, engine: string) => `kept ${kept} / dropped ${dropped} engine block(s) for ${engine}`,
} as const;

/** Texts of the engine registry (`engines.ts`). */
export const ENGINE_REGISTRY_MESSAGES = {
  unknownEngine: (id: string) => `Unknown engine: ${id}`,
} as const;
