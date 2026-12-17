// --- CLI: unikit-ai config <get | list | set | unset> ---
// Settings of UniKit in two layers (DEC-011…DEC-024, ADR-0002): the project file `.unikit/config.yaml`
// over the global file `~/.unikit/config.yaml` (UNIKIT_GLOBAL_DIR moves it). Skills and scripts read a
// value with its source (`get`); a person or CI writes one value into the chosen file (`set`, `unset`)
// by an edit at the range of one node — comments and alignment stay. The CLI writes the project file
// only once /unikit has created it, and the global folder only on a write. `init` / `update` never
// call these commands.
// Exit codes are a subset of the rules codes: 0 · 1 · 3 · 5 (and 4 for `config edit`).

import chalk from 'chalk';
import path from 'path';
import { configExists } from '../../core/config.js';
import { EXIT } from './rules.js';
import {
  findCatalogEntry, loadCatalog, loadExtensionCatalog, parseCliValue, parseConfigKey,
  type CatalogEntry, type ExtensionCatalog,
} from '../../core/config-layers/catalog.js';
import {
  readConfigLayers, reportIgnoredLayers, resolveValue, unusableLayerMessage,
  type ConfigLayer, type ConfigLayerName, type ConfigSource,
} from '../../core/config-layers/layers.js';
import {
  ConfigEditError, ConfigWriteError, renderScalar, setValueInText, unsetValueInText, writeConfigTextAtomic,
} from '../../core/config-layers/yaml-edit.js';
import type { CommanderError } from 'commander';
import { formatGetValue, logPreview } from '../../core/config-layers/format.js';
import {
  CONFIG_FILE_NAME, CONFIG_KEY_SEPARATOR, CONFIG_LOG_COMPONENT, CONFIG_MESSAGES, EXTENSIONS_SECTION,
  GLOBAL_CONFIG_HEADER,
} from '../../core/constants-config.js';
import { UNIKIT_DIR } from '../../core/constants.js';
import { logInfo, setInfoToStderr } from '../../utils/log.js';

export interface ConfigLayerOptions {
  project?: boolean;
  global?: boolean;
}

export interface ConfigReadOptions extends ConfigLayerOptions {
  json?: boolean;
}

export interface ConfigCommandResult {
  code: number;
  value?: unknown;
  source?: ConfigSource;
}

/** The project file as the messages name it. */
export const PROJECT_CONFIG_DISPLAY = path.posix.join(UNIKIT_DIR, CONFIG_FILE_NAME);

export function failWith(code: number, message: string): ConfigCommandResult {
  console.error(chalk.red(message));
  return { code };
}

/** `--project` / `--global` of a read: none, one, or an error for both. */
export function readLayerOf(options: ConfigLayerOptions): { ok: true; only?: ConfigLayerName } | { ok: false } {
  if (options.project && options.global) return { ok: false };
  if (options.project) return { ok: true, only: 'project' };
  if (options.global) return { ok: true, only: 'global' };
  return { ok: true };
}

export async function projectDirOf(cwd: string): Promise<string | null> {
  return (await configExists(cwd)) ? cwd : null;
}

/**
 * Runs one config command at the CLI boundary: a failed write is exit 5, any other unexpected error
 * (an unreadable template of a broken package, an unreadable folder) is its message and exit 1 —
 * never a stack trace.
 */
export async function runAtBoundary(run: () => Promise<ConfigCommandResult>): Promise<void> {
  let result: ConfigCommandResult;
  try {
    result = await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    result = failWith(error instanceof ConfigWriteError ? EXIT.VALIDATION_FAILED : EXIT.NOT_FOUND, message);
  }
  if (result.code !== EXIT.SUCCESS) process.exit(result.code);
}

/**
 * Exit of commander's own argument errors (too many arguments, an unknown option such as a value
 * `-5` written before `--`): exit 3 like every other invalid argument of `config`; help stays 0.
 */
export function exitOnArgumentError(error: CommanderError): never {
  process.exit(error.exitCode === EXIT.SUCCESS ? EXIT.SUCCESS : EXIT.INVALID_ARGS);
}

/** stdout of a `--json` read is the answer alone: INFO lines of `--verbose` go to stderr. */
async function withJsonStdout<T>(json: boolean | undefined, run: () => Promise<T>): Promise<T> {
  if (!json) return run();
  setInfoToStderr(true);
  try {
    return await run();
  } finally {
    setInfoToStderr(false);
  }
}

// =====================================================================
// get
// =====================================================================

export async function runConfigGet(
  cwd: string,
  key: string,
  options: ConfigReadOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigCommandResult> {
  return withJsonStdout(options.json, () => readOneKey(cwd, key, options, env));
}

async function readOneKey(cwd: string, key: string, options: ConfigReadOptions, env: NodeJS.ProcessEnv): Promise<ConfigCommandResult> {
  const layerChoice = readLayerOf(options);
  if (!layerChoice.ok) return failWith(EXIT.INVALID_ARGS, CONFIG_MESSAGES.bothFlags);

  const projectDir = await projectDirOf(cwd);
  const extensions = await loadExtensionCatalog(projectDir);
  const parsed = parseConfigKey(key, extensions.installedNames);
  if (!parsed.ok) return failWith(EXIT.INVALID_ARGS, parsed.error);

  const layers = await readConfigLayers(projectDir, env);
  reportIgnoredLayers(layers);
  const { value, source } = resolveValue(layers, parsed.segments, layerChoice.only);
  logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.resolved(key, source, logPreview(value)));

  if (options.json) {
    console.log(JSON.stringify({ value: value ?? null, source }));
  } else if (source !== 'unset' && value !== null && value !== undefined) {
    console.log(formatGetValue(value));
  }
  return { code: EXIT.SUCCESS, value: value ?? null, source };
}

export async function configGetCommand(key: string, options: ConfigReadOptions = {}): Promise<void> {
  await runAtBoundary(() => runConfigGet(process.cwd(), key, options));
}

// =====================================================================
// set / unset — shared steps
// =====================================================================

/** Exactly one of --project / --global for a write. */
function writeLayerOf(options: ConfigLayerOptions): { ok: true; target: ConfigLayerName } | { ok: false; message: string } {
  if (options.project && options.global) return { ok: false, message: CONFIG_MESSAGES.bothFlags };
  if (options.project) return { ok: true, target: 'project' };
  if (options.global) return { ok: true, target: 'global' };
  return { ok: false, message: CONFIG_MESSAGES.chooseFile };
}

interface WriteTarget {
  layer: ConfigLayer;
  display: string;
}

/** The file a write goes to, or the result that refuses it (codes 1 and 5). */
export async function resolveWriteTarget(
  target: ConfigLayerName,
  projectDir: string | null,
  env: NodeJS.ProcessEnv,
): Promise<{ ok: true; target: WriteTarget } | { ok: false; result: ConfigCommandResult }> {
  if (target === 'project' && projectDir === null) {
    return { ok: false, result: failWith(EXIT.NOT_FOUND, CONFIG_MESSAGES.notAProject) };
  }
  const layers = await readConfigLayers(projectDir, env);
  const layer = target === 'project' ? layers.project as ConfigLayer : layers.global;
  if (target === 'project' && !layer.exists) {
    return { ok: false, result: failWith(EXIT.NOT_FOUND, CONFIG_MESSAGES.noProjectFile) };
  }
  if (layer.exists && layer.error !== null) {
    return { ok: false, result: failWith(EXIT.VALIDATION_FAILED, unusableLayerMessage(layer)) };
  }
  const display = target === 'project' ? PROJECT_CONFIG_DISPLAY : layer.path;
  return { ok: true, target: { layer, display } };
}

/** A refused edit: a section or a scalar in the way is the caller's mistake (3); the file is the problem otherwise (5). */
export function editFailure(key: string, error: unknown): ConfigCommandResult {
  if (!(error instanceof ConfigEditError)) throw error;
  const code = error.code === 'section' || error.code === 'not-a-mapping' ? EXIT.INVALID_ARGS : EXIT.VALIDATION_FAILED;
  return failWith(code, CONFIG_MESSAGES.badValue(key, error.message));
}

/** A write the disk refused: exit 5 with its message (nothing else was written). */
export function writeFailure(error: unknown): ConfigCommandResult {
  if (!(error instanceof ConfigWriteError)) throw error;
  return failWith(EXIT.VALIDATION_FAILED, error.message);
}

/** The catalog entry a `set` checks the value against; `null` when the key is not checked. */
function entryForSet(
  key: string,
  segments: readonly string[],
  catalog: readonly CatalogEntry[],
  extensions: ExtensionCatalog,
): { ok: true; entry: CatalogEntry | null } | { ok: false; message: string } {
  if (segments[0] !== EXTENSIONS_SECTION) {
    const entry = findCatalogEntry(catalog, key);
    return entry !== null && entry.origin === 'framework' ? { ok: true, entry } : { ok: false, message: CONFIG_MESSAGES.unknownKey(key) };
  }
  if (segments.length < 3) return { ok: false, message: CONFIG_MESSAGES.unknownKey(key) };

  const name = segments[1];
  if (extensions.declaringNames.includes(name)) {
    const entry = findCatalogEntry(extensions.entries, key);
    if (entry !== null) return { ok: true, entry };
    const prefix = [EXTENSIONS_SECTION, name].join(CONFIG_KEY_SEPARATOR) + CONFIG_KEY_SEPARATOR;
    const declared = extensions.entries.filter(e => e.extension === name).map(e => e.key.slice(prefix.length));
    return { ok: false, message: CONFIG_MESSAGES.unknownExtensionKey(key, name, declared) };
  }
  logInfo(CONFIG_LOG_COMPONENT, extensions.installedNames.includes(name)
    ? CONFIG_MESSAGES.extensionUndeclared(name)
    : CONFIG_MESSAGES.extensionNotChecked(name));
  return { ok: true, entry: null };
}

// =====================================================================
// set
// =====================================================================

export async function runConfigSet(
  cwd: string,
  key: string,
  rawValue: string,
  options: ConfigLayerOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigCommandResult> {
  const layerChoice = writeLayerOf(options);
  if (!layerChoice.ok) return failWith(EXIT.INVALID_ARGS, layerChoice.message);

  const projectDir = await projectDirOf(cwd);
  const { entries, extensions } = await loadCatalog(projectDir);
  const parsed = parseConfigKey(key, extensions.installedNames);
  if (!parsed.ok) return failWith(EXIT.INVALID_ARGS, parsed.error);

  const checked = entryForSet(key, parsed.segments, entries, extensions);
  if (!checked.ok) return failWith(EXIT.INVALID_ARGS, checked.message);
  const value = parseCliValue(rawValue, checked.entry);
  if (!value.ok) return failWith(EXIT.INVALID_ARGS, CONFIG_MESSAGES.badValue(key, value.error));

  const resolved = await resolveWriteTarget(layerChoice.target, projectDir, env);
  if (!resolved.ok) return resolved.result;
  const { layer, display } = resolved.target;

  let text: string;
  try {
    text = setValueInText(layer.text ?? GLOBAL_CONFIG_HEADER, parsed.segments, value.value);
  } catch (error) {
    return editFailure(key, error);
  }
  if (text !== layer.text) {
    try {
      await writeConfigTextAtomic(layer.path, text);
    } catch (error) {
      return writeFailure(error);
    }
    logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.written(key, layer.path));
  }
  console.log(CONFIG_MESSAGES.set(key, renderScalar(value.value), display));
  return { code: EXIT.SUCCESS };
}

export async function configSetCommand(key: string, value: string, options: ConfigLayerOptions = {}): Promise<void> {
  await runAtBoundary(() => runConfigSet(process.cwd(), key, value, options));
}

// =====================================================================
// unset
// =====================================================================

export async function runConfigUnset(
  cwd: string,
  key: string,
  options: ConfigLayerOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigCommandResult> {
  const layerChoice = writeLayerOf(options);
  if (!layerChoice.ok) return failWith(EXIT.INVALID_ARGS, layerChoice.message);

  const projectDir = await projectDirOf(cwd);
  const extensions = await loadExtensionCatalog(projectDir);
  const parsed = parseConfigKey(key, extensions.installedNames);
  if (!parsed.ok) return failWith(EXIT.INVALID_ARGS, parsed.error);

  if (layerChoice.target === 'project' && projectDir === null) {
    return failWith(EXIT.NOT_FOUND, CONFIG_MESSAGES.notAProject);
  }
  const layers = await readConfigLayers(projectDir, env);
  const layer = layerChoice.target === 'project' ? layers.project as ConfigLayer : layers.global;
  const display = layerChoice.target === 'project' ? PROJECT_CONFIG_DISPLAY : layer.path;
  // A file that exists but is broken or unreadable is refused before "not set": its keys are unknown.
  if (layer.exists && layer.error !== null) return failWith(EXIT.VALIDATION_FAILED, unusableLayerMessage(layer));
  if (!layer.exists || layer.text === null) {
    console.log(CONFIG_MESSAGES.notSet(key, display));
    return { code: EXIT.SUCCESS };
  }

  let result: { text: string; removed: boolean };
  try {
    result = unsetValueInText(layer.text, parsed.segments);
  } catch (error) {
    return editFailure(key, error);
  }
  if (!result.removed) {
    console.log(CONFIG_MESSAGES.notSet(key, display));
    return { code: EXIT.SUCCESS };
  }
  try {
    await writeConfigTextAtomic(layer.path, result.text);
  } catch (error) {
    return writeFailure(error);
  }
  logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.written(key, layer.path));
  console.log(CONFIG_MESSAGES.removed(key, display));
  return { code: EXIT.SUCCESS };
}

export async function configUnsetCommand(key: string, options: ConfigLayerOptions = {}): Promise<void> {
  await runAtBoundary(() => runConfigUnset(process.cwd(), key, options));
}
