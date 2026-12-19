// Constants of the re-measure helper of the Unity CLI bridge (docs/maintainers/bridge-remeasure.md).
export const EXIT = Object.freeze({ OK: 0, USAGE: 1, SNAPSHOT_FAILED: 2, DETAIL_NOT_READ_ONLY: 3, NAME_FINDINGS: 4 });
export const FILES = Object.freeze({ VERSION: 'cli-version.txt', TREE: 'cli-tree.json', CATALOG: 'catalog.json' });
export const DEFAULT_BINARY = 'unity';
export const SCRIPT_BINARY_EXTENSIONS = Object.freeze(['.mjs', '.js']); // test seam: such a --binary runs through process.execPath
export const LOG_COMPONENT = 'bridge-remeasure';
export const MAX_BUFFER_BYTES = 256 * 1024 * 1024; // the full tree is ~1.9 MB, the full catalog ~0.4 MB
export const VERSION_ARGS = Object.freeze(['--version']);
export const TREE_ARGS = Object.freeze(['commands', '--format', 'json', '--non-interactive', '--no-color', '--quiet']);
export const TREE_COMPACT_FLAG = '--compact';
export const CATALOG_ARGS = Object.freeze(['command', '--detail', 'full', '--format', 'json', '--non-interactive', '--no-color', '--quiet']);
export const PROJECT_FLAG = '--project-path';
export const CLI_EXIT_BAD_ARGS = 2; // the Unity CLI refuses an option it does not know with exit 2
export const DETAIL_PARAMETER = 'detail';
export const ROOT_FLAGS = Object.freeze(['--version', '-V', '--help', '-h']);
export const HELP_FLAGS = Object.freeze(['--help', '-h']); // every command of the CLI takes them; the tree does not list them
export const PIPELINE_COMMAND_NODE = 'command';
export const PLACEHOLDER_PATTERN = /[<>\[\]{}$…|]|\.\.\./;
export const DESCRIPTION_MAX_CHARS = 160;
// Boolean catalog fields named next to an added command in the report: these two always, then every other field
// except the ones each entry has carried since the first package (so a new field such as mayReloadDomain shows up).
export const REPORTED_FLAGS = Object.freeze(['readOnly', 'destructive']);
export const UNREPORTED_FLAGS = Object.freeze(['idempotent', 'mainThreadRequired']);
export const EMPTY_CELL = '—';
