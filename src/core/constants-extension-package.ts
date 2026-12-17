// Acceptance of an extension (DEC-023…DEC-026, ADR-0003): the rule of a NEW extension's name, the
// manifest fields `files` and `settings`, what is copied into `.unikit/extensions/<name>/`, and the
// checks run over that copy. Split out of `constants.ts`, which sits at the Part 7i ceiling; NOT
// re-exported from it — consumers import `./constants-extension-package.js` directly.

/** Name of a NEW extension: as `EXT_NAME_PATTERN` of `extensions.ts`, without '.'. */
export const EXT_NEW_NAME_PATTERN = /^[a-zA-Z0-9_@][\w@/-]*$/;
export const EXTENSION_PACKAGE_LOG_COMPONENT = 'extension-package';

/** A key of `settings[]` in `extension.json`: dotted, lower-case segments of a-z, 0-9, `_` and `-`. */
export const EXTENSION_SETTING_KEY_PATTERN = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
/** The types a key of `settings[]` may declare. */
export const EXTENSION_SETTING_TYPES = ['string', 'path', 'bool', 'number', 'enum'] as const;
/** The one type whose key carries `values`. */
export const EXTENSION_SETTING_ENUM_TYPE = 'enum';

/** Subject `relativePathError` names in the reason of a bad `files[]` entry. */
export const FILES_PATH_SUBJECT = 'it';

/** The manifest file of an extension. */
export const EXTENSION_MANIFEST_FILE = 'extension.json';

/** The directory git keeps its data in: never part of a copy, never allowed in `files`. */
export const GIT_DIR_NAME = '.git';
/** Separator git puts between the entries of `ls-files -z`. */
export const GIT_LS_FILES_SEPARATOR = '\0';
/** Upper bound of the `git ls-files` output (bytes): a large repository must not cut the list. */
export const GIT_LS_FILES_MAX_BUFFER = 2 ** 30;
/** The listing runs no hook of the extension's own repository (`core.fsmonitor` is a command). */
export const GIT_LS_FILES_CONFIG = ['-c', 'core.quotepath=off', '-c', 'core.fsmonitor=false'] as const;
/** Variables of the caller that would point git at another repository than the extension folder. */
export const GIT_LOCATION_ENV_VARS = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
] as const;

/** Files whose text the acceptance scans for paths into the extension's own folder (DEC-026). */
export const EXTENSION_PATH_SCAN_EXTENSIONS = ['.md', '.py', '.mjs', '.js', '.cjs', '.ts', '.sh', '.ps1'] as const;
/** Characters that follow a path written as a template (`<file>`, `*.py`, `{{…}}`): such a path is not checked. */
export const EXTENSION_PATH_TEMPLATE_CHARS = ['<', '*', '{'] as const;
/** Characters inside a path that make it a template of a shell or script (`$NAME`, `%NAME%`): not checked. */
export const EXTENSION_PATH_VARIABLE_CHARS = ['$', '%'] as const;
/** Where the path part of a link ends: an anchor or a query. */
export const EXTENSION_PATH_SUFFIX_RE = /[#?].*$/;
/** Engine the block syntax is checked with: any known id parses every block the same way. */
export const EXTENSION_ENGINE_BLOCK_PROBE_ENGINE = 'unity';

/** Every text of tasks 11-14 (the rule of messages): strings and formatters. */
export const EXTENSION_PACKAGE_MESSAGES = {
  nameDotError: 'Extension name must not contain "." — it would make the settings path extensions.<name>.<key> ambiguous',
  nameNewPattern: 'Extension name must start with alphanumeric/_ /@ and contain only word chars, @, /, -',
  nameDotWarn: (name: string) => `extension "${name}": a dot in the name is no longer accepted for new extensions — rename it; its settings cannot be addressed by unikit-ai config get/set/unset`,

  filesNotArray: '"files" must be an array of strings',
  /** `reason` comes from `relativePathError(value, FILES_PATH_SUBJECT)`. */
  filesBadPath: (i: number, reason: string) => `"files[${i}]" is not usable: ${reason}`,
  filesGit: (i: number) => `"files[${i}]" must not name .git`,
  settingsNotArray: '"settings" must be an array of objects',
  settingsBadKey: (i: number) => `"settings[${i}].key" must be a dotted lower-case key (a-z, 0-9, _ and -)`,
  settingsDuplicate: (key: string) => `duplicate settings key "${key}"`,
  settingsBadType: (i: number) => `"settings[${i}].type" must be one of string, path, bool, number, enum`,
  settingsEnumValues: (i: number) => `"settings[${i}].values" must be a non-empty array of unique strings for type enum`,
  settingsValuesNotAllowed: (i: number) => `"settings[${i}].values" is only allowed for type enum`,
  settingsBadDescription: (i: number) => `"settings[${i}].description" must be a string`,
  settingsOverlap: (section: string, key: string) =>
    `"settings" key "${section}" is a section of key "${key}" — one key cannot hold a value and other keys`,

  gitUnavailable: (name: string, reason: string) => `${name}: git ls-files unavailable (${reason}) — copying everything except .git`,
  gitManifestNotListed: (name: string) => `${name}: git does not list extension.json here (ignored folder) — copying everything except .git`,
  linkOutside: (name: string, rel: string) => `${name}: ${rel} points outside the extension — not copied`,
  nestedRepository: (name: string, rel: string, files: number) => `${name}: ${rel} is a repository of its own — ${files} file(s) by its git list`,
  namedPathDropped: (rel: string, reason: string) => `"${rel}" is named by extension.json but not copied — ${reason}`,
  namedPathIgnored: 'ignored by git: commit it or un-ignore it',
  namedPathOutside: 'it is a link outside the extension',
  namedPathSpelled: (actual: string) => `the path on disk is spelled "${actual}"`,
  renamedSource: (installed: string, renamed: string) =>
    `extension "${installed}": its source now names itself "${renamed}" — remove it and add the source again to install it under the new name`,
  filesNoMatch: (entry: string) => `"files" entry "${entry}" matches no file of the extension (missing, or ignored by git)`,
  noGitHint: (name: string) => `extension "${name}": copied everything except .git — list what it needs at run time in "files" of extension.json to copy less`,
  packageSummary: (name: string, files: number, rule: string, narrowed: boolean) => `${name}: ${files} file(s), rule=${rule}${narrowed ? '+files' : ''}`,

  pathNotInstalled: (p: string) => `${p} is referenced but not installed — add it to "files"`,
  unknownEngineDir: (dir: string) => `${dir} is not an engine this build knows — skipped`,
  skillMdInEngines: (file: string) => `${file} is ignored — SKILL.md is one for all engines`,
  unknownEngineId: (file: string, id: string) => `${file} names unknown engine "${id}" in an engine block`,
  engineBlockError: (file: string, message: string) => `${file}: ${message}`,
  checksFailed: (name: string, message: string) => `extension "${name}": acceptance checks failed — ${message}`,
  checksSummary: (name: string, findings: number, scanned: number) => `${name}: acceptance checks — ${findings} finding(s) over ${scanned} file(s)`,
  withName: (name: string, message: string) => `${name}: ${message}`,
} as const;
