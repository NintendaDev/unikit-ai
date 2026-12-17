// The settings layers of UniKit (DEC-011…DEC-022, ADR-0002): the project file `.unikit/config.yaml`
// over the global file `~/.unikit/config.yaml` (moved by `UNIKIT_GLOBAL_DIR`), and the commands
// `unikit-ai config get | list | set | unset | edit`. Split out of `constants.ts`, which sits at the
// Part 7i ceiling; NOT re-exported from it — consumers import `./constants-config.js` directly.
// The installer (`init` / `update`) never imports the `config-layers` module: it reads no config.yaml.

export const UNIKIT_GLOBAL_DIR_ENV = 'UNIKIT_GLOBAL_DIR';
export const CONFIG_FILE_NAME = 'config.yaml';
/** Value of `{{unikit_global_dir}}` (REQ-012): written literally, never an absolute path. */
export const GLOBAL_DIR_DISPLAY = '~/.unikit';
export const CONFIG_LOG_COMPONENT = 'config';
/** Top-level section of the extensions' own settings: `extensions.<name>.<key>`. */
export const EXTENSIONS_SECTION = 'extensions';
/** A substitution of the template (`{{LANGUAGE_UI}}`), quoted before the template is parsed. */
export const CONFIG_PLACEHOLDER_RE = /\{\{([A-Z][A-Z0-9_]*)\}\}/g;
/** The template the framework catalog is read from (DEC-019), under `skills/unikit/references/`. */
export const CONFIG_TEMPLATE_FILE = 'config-template.yaml';
/** The skill whose references hold the template. */
export const CONFIG_TEMPLATE_SKILL = 'unikit';
/** The first lines of a global file the CLI creates. */
export const GLOBAL_CONFIG_HEADER = '# UniKit global settings, written by `unikit-ai config`.\n# A value in a project\'s .unikit/config.yaml wins over this file.\n';
/** Separator of the segments of a key. */
export const CONFIG_KEY_SEPARATOR = '.';
/** A key segment written without quotes; any other is written as a JSON string (`"@scope/ext"`). */
export const CONFIG_PLAIN_KEY_SEGMENT = /^[A-Za-z0-9_-]+$/;
/** An inline-comment domain `a | b | c` of the template. */
export const CONFIG_DOMAIN_SEPARATOR = '|';
/** The one domain that makes a key a yes/no key. */
export const CONFIG_BOOL_DOMAIN = ['true', 'false'] as const;
/** A number value given on the command line. */
export const CONFIG_NUMBER_RE = /^-?\d+(\.\d+)?$/;
/** A byte order mark at the start of a file: not a column of the first line. */
export const BYTE_ORDER_MARK = '\uFEFF';
/** Attempts of the rename that ends an atomic write, and the pause between them (Windows may hold the file). */
export const CONFIG_WRITE_ATTEMPTS = 5;
export const CONFIG_WRITE_RETRY_DELAY_MS = 100;
/** Error codes of a rename that another process holding the file can cause, worth another attempt. */
export const CONFIG_WRITE_RETRY_CODES = ['EPERM', 'EBUSY', 'EACCES'] as const;
/** A key segment that would reach the prototype of a plain object. */
export const CONFIG_FORBIDDEN_SEGMENTS = ['__proto__'] as const;
/** Longest value printed into the log before it is cut with `…`. */
export const CONFIG_LOG_VALUE_LIMIT = 80;
/** Mark of an absent value in the text tables of `config list` and `config edit`. */
export const CONFIG_ABSENT_MARK = '—';
/** Width of a separator line of `config list`. */
export const CONFIG_LIST_RULE = '─';

export const CONFIG_GROUP_DESCRIPTION = 'Settings of UniKit: the project file and the global file (~/.unikit/config.yaml)';
export const CONFIG_GET_DESCRIPTION = 'Print the value of one key: project over global, or one file with --project / --global';
export const CONFIG_LIST_DESCRIPTION = 'List the keys of the framework and of the installed extensions with their values in both files';
export const CONFIG_SET_DESCRIPTION = 'Write one value into the project file (--project) or the global file (--global)';
export const CONFIG_UNSET_DESCRIPTION = 'Remove one key from the project file (--project) or the global file (--global)';
export const CONFIG_PROJECT_FLAG_DESCRIPTION = 'The project file .unikit/config.yaml only';
export const CONFIG_GLOBAL_FLAG_DESCRIPTION = 'The global file only (~/.unikit/config.yaml, or UNIKIT_GLOBAL_DIR)';
export const CONFIG_JSON_FLAG_DESCRIPTION = 'Output as JSON';

/** Column titles of `config list`. */
export const CONFIG_LIST_COLUMNS = { key: 'KEY', project: 'PROJECT', global: 'GLOBAL', effective: 'EFFECTIVE' } as const;

/** Read errors that mean "no such file": the file is absent, or a folder on its path is a file. Any other error is "unreadable". */
export const CONFIG_MISSING_FILE_CODES: readonly string[] = ['ENOENT', 'ENOTDIR'];

/** Every text of phases 5-6 (the rule of messages): strings and formatters. */
export const CONFIG_MESSAGES = {
  layerIgnored: (file: string, error: string) => `${file} is not valid YAML (${error}) — this file is ignored`,
  layerUnreadable: (file: string, reason: string) => `${file} cannot be read (${reason}) — this file is ignored`,
  layerReadFailed: (file: string, reason: string) => `read ${file}: ${reason} — treated as unreadable, not as missing`,
  rootNotMapping: 'root is not a mapping',
  layers: (project: string, projectExists: boolean, global: string, globalExists: boolean) =>
    `layers: project=${project} (${projectExists ? 'exists' : 'missing'}) global=${global} (${globalExists ? 'exists' : 'missing'})`,
  noProjectLabel: 'none',

  // yaml-edit.ts
  fileRoot: 'the file root',
  notSection: (prefix: string) => `${prefix} is not a section`,
  flowStyle: (prefix: string) => `edit the file by hand: ${prefix} is written in flow style`,
  isSection: (key: string) => `${key} is a section, not a value`,
  oneLine: 'a value must be one line',
  verifyChanged: 'the edit would change other settings — nothing written',
  verifyUnreadable: (error: string) => `the edited text would not parse (${error}) — nothing written`,
  writeFailed: (file: string, reason: string) => `could not write ${file}: ${reason}`,
  edit: (key: string, kind: string, offset: number) => `edit ${key}: ${kind} at offset ${offset}`,

  // catalog.ts
  templateUnreadable: (file: string) => `config template not readable: ${file}`,
  catalog: (framework: number, extension: number) => `catalog: ${framework} framework key(s), ${extension} extension key(s)`,
  invalidKey: (key: string) => `invalid key "${key}"`,
  ambiguousKey: (key: string, name: string) =>
    `key "${key}" is ambiguous: extension "${name}" has a "." in its name — rename the extension to address its settings`,
  expectedBool: 'expected true or false',
  expectedNumber: 'expected a number',
  expectedOneOf: (values: readonly string[]) => `expected one of: ${values.join(', ')}`,

  // config.ts
  bothFlags: 'use either --project or --global',
  chooseFile: 'choose the file: --project or --global',
  unknownKey: (key: string) => `unknown key "${key}" — see unikit-ai config list`,
  unknownExtensionKey: (key: string, name: string, declared: readonly string[]) =>
    `unknown key "${key}" — extension "${name}" declares: ${declared.length > 0 ? declared.join(', ') : 'none'}`,
  extensionNotChecked: (name: string) => `extension "${name}" is not installed here — value not checked`,
  extensionUndeclared: (name: string) => `extension "${name}" declares no settings — value not checked`,
  notAProject: 'not a UniKit project (no .unikit.json here)',
  noProjectFile: '.unikit/config.yaml does not exist — run /unikit in your agent first',
  brokenFile: (file: string, error: string) => `${file} is not valid YAML: ${error} — fix it by hand`,
  unreadableFile: (file: string, reason: string) => `${file} cannot be read (${reason}) — nothing is written; check its permissions`,
  badValue: (key: string, error: string) => `${key}: ${error}`,
  set: (key: string, value: string, file: string) => `Set ${key} = ${value} in ${file}`,
  removed: (key: string, file: string) => `Removed ${key} from ${file}`,
  notSet: (key: string, file: string) => `${key} is not set in ${file}`,
  resolved: (key: string, source: string, value: string) => `get ${key}: source=${source} value=${value}`,
  written: (key: string, file: string) => `write ${key} → ${file}`,
  effective: (value: string, source: string) => `${value} (${source})`,
} as const;

// --- config edit (phase 6, DEC-015) ---

export const CONFIG_EDIT_DESCRIPTION = 'Edit settings in a table (one file per run); needs a terminal';
/** Rows shown at once by the table prompt. */
export const CONFIG_EDIT_PAGE_SIZE = 20;
/** Indent of a key inside the section of one extension. */
export const CONFIG_EDIT_EXTENSION_INDENT = '  ';
/** The question of the table. */
export const CONFIG_EDIT_PICK_ROW = 'Choose a setting';
/** Indent of the header line under the table question: the width of the prompt's row marker. */
export const CONFIG_EDIT_ROW_PREFIX = '  ';
/** Mark of the edited column in the header. */
export const CONFIG_EDIT_EDITED_MARK = ' ✎';
/** Values of the choices that are not a key or a value. */
export const CONFIG_EDIT_CHOICES = {
  save: '__save__',
  quit: '__quit__',
  enter: '__enter__',
  remove: '__remove__',
  back: '__back__',
} as const;

/** Every text of `config edit`: strings and formatters. */
export const CONFIG_EDIT_MESSAGES = {
  needsTty: 'config edit needs a terminal — use `unikit-ai config set` / `config unset` instead',
  whichFile: 'Which file do you want to edit?',
  fileGlobal: (file: string) => `Global file (${file})`,
  fileProject: 'Project file (.unikit/config.yaml)',
  noProjectFile: 'This project has no .unikit/config.yaml yet (run /unikit) — editing the global file',
  table: (header: string) => `${CONFIG_EDIT_PICK_ROW}\n${CONFIG_EDIT_ROW_PREFIX}${header}`,
  fileChanged: (file: string) => `${file} changed while the table was open — your changes go on top of the current file`,
  pickValue: (key: string, type: string) => `${key} (${type})`,
  enterValue: (key: string) => `New value of ${key}`,
  save: '✔ Save and exit',
  quit: '✖ Exit without saving',
  remove: (effect: string) => `— remove from this file (${effect})`,
  effectGlobal: (value: string) => `the global value will apply: ${value}`,
  effectProject: (value: string) => `the project value still wins: ${value}`,
  effectDefault: 'no value — the skill uses its own default',
  enter: 'Enter a value…',
  back: '← back',
  discard: (n: number) => `Discard ${n} unsaved change(s)?`,
  saved: (n: number, file: string) => `Saved ${n} change(s) to ${file}`,
  editError: (key: string, message: string) => `${key}: ${message}`,
  unsavedMark: ' *',
  section: (name: string) => `── ${name} ──`,
  extensionSection: (name: string) => `── ${EXTENSIONS_SECTION}: ${name} ──`,
  state: (target: string, rows: number, pending: number) => `edit target=${target} rows=${rows} pending=${pending}`,
} as const;
