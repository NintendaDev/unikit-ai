// Reading the two settings layers and the one merge rule (ADR-0002, option B): the value of a key is
// project ?? global ?? the default of the skill (DEC-012). Mappings merge key by key, deeply; a list or
// a scalar of the project replaces the global one whole; an explicit `null` of the project is the
// project's value. The CLI knows no defaults (REQ-014): an absent key is `unset`.

import fs from 'fs-extra';
import YAML, { isMap } from 'yaml';
import { logInfo, logWarn } from '../../utils/log.js';
import { CONFIG_LOG_COMPONENT, CONFIG_MESSAGES, CONFIG_MISSING_FILE_CODES } from '../constants-config.js';
import { globalConfigPath, projectConfigPath } from './paths.js';

export type ConfigLayerName = 'project' | 'global';
export type ConfigSource = 'project' | 'global' | 'merged' | 'unset';

export interface ConfigLayer {
  name: ConfigLayerName;
  path: string;
  exists: boolean;
  /** Raw text when the file exists. */
  text: string | null;
  /** Null when the file is missing or invalid. */
  data: Record<string, unknown> | null;
  /** First YAML error, `root is not a mapping`, or — with `unreadable` — the reason the read failed. */
  error: string | null;
  /** The file exists but could not be read (permissions, a folder at its path): never "missing", never written over. */
  unreadable?: boolean;
}

export interface ConfigLayers {
  project: ConfigLayer | null;
  global: ConfigLayer;
}

function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

/** Parse the text of one layer: the data, or the first error. An empty file is an empty mapping. */
export function parseConfigText(text: string): { data: Record<string, unknown> | null; error: string | null } {
  const doc = YAML.parseDocument(text);
  if (doc.errors.length > 0) return { data: null, error: firstLine(doc.errors[0].message) };
  if (doc.contents === null) return { data: {}, error: null };
  if (!isMap(doc.contents)) return { data: null, error: CONFIG_MESSAGES.rootNotMapping };
  return { data: doc.toJS() as Record<string, unknown>, error: null };
}

export async function readConfigLayer(name: ConfigLayerName, filePath: string): Promise<ConfigLayer> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (readError) {
    const code = (readError as NodeJS.ErrnoException).code;
    if (code !== undefined && CONFIG_MISSING_FILE_CODES.includes(code)) {
      return { name, path: filePath, exists: false, text: null, data: null, error: null };
    }
    // Only "no such file" is absent: a file that exists but cannot be read must never be taken for a
    // missing one, or a write would replace it with the header and one key.
    const reason = code ?? (readError instanceof Error ? readError.message : String(readError));
    logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.layerReadFailed(filePath, reason));
    return { name, path: filePath, exists: true, text: null, data: null, error: reason, unreadable: true };
  }
  const { data, error } = parseConfigText(text);
  return { name, path: filePath, exists: true, text, data, error };
}

export async function readConfigLayers(projectDir: string | null, env?: NodeJS.ProcessEnv): Promise<ConfigLayers> {
  const project = projectDir === null ? null : await readConfigLayer('project', projectConfigPath(projectDir));
  const global = await readConfigLayer('global', globalConfigPath(env));
  logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.layers(
    project?.path ?? CONFIG_MESSAGES.noProjectLabel, project?.exists ?? false, global.path, global.exists,
  ));
  return { project, global };
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A key present with an empty value (`key:`) is found, with `null`. */
export function getAtPath(data: Record<string, unknown> | null, segments: readonly string[]): { found: boolean; value: unknown } {
  let current: unknown = data;
  for (const segment of segments) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) return { found: false, value: null };
    current = current[segment];
  }
  return { found: data !== null, value: current };
}

export function deepMerge(globalValue: unknown, projectValue: unknown): unknown {
  if (!isPlainObject(globalValue) || !isPlainObject(projectValue)) return projectValue;
  const merged: Record<string, unknown> = { ...globalValue };
  for (const [key, value] of Object.entries(projectValue)) {
    merged[key] = Object.hasOwn(globalValue, key) ? deepMerge(globalValue[key], value) : value;
  }
  return merged;
}

/** The value of a key and where it came from; `only` reads one layer. */
export function resolveValue(
  layers: ConfigLayers,
  segments: readonly string[],
  only?: ConfigLayerName,
): { value: unknown; source: ConfigSource } {
  const fromProject = getAtPath(layers.project?.data ?? null, segments);
  const fromGlobal = getAtPath(layers.global.data, segments);

  if (only !== undefined) {
    const hit = only === 'project' ? fromProject : fromGlobal;
    return hit.found ? { value: hit.value, source: only } : { value: null, source: 'unset' };
  }
  // The merge rule applies at every level: a scalar or an explicit null the project sets on an
  // ancestor hides the global keys below it, exactly as it hides the global section itself.
  const effective = getAtPath(mergedData(layers), segments);
  if (!effective.found) return { value: null, source: 'unset' };
  if (!fromProject.found) return { value: fromGlobal.value, source: 'global' };
  if (fromGlobal.found && isPlainObject(fromProject.value) && isPlainObject(fromGlobal.value)) {
    return { value: effective.value, source: 'merged' };
  }
  return { value: fromProject.value, source: 'project' };
}

/** The two files merged by the rule above; null when neither file has data. */
function mergedData(layers: ConfigLayers): Record<string, unknown> | null {
  const project = layers.project?.data ?? null;
  const global = layers.global.data;
  if (project === null) return global;
  if (global === null) return project;
  return deepMerge(global, project) as Record<string, unknown>;
}

/** One WARN line (stderr) per existing layer that does not parse: it is ignored for reading. */
export function reportIgnoredLayers(layers: ConfigLayers): void {
  for (const layer of [layers.project, layers.global]) {
    if (layer?.exists && layer.error !== null) {
      logWarn(CONFIG_LOG_COMPONENT, layer.unreadable
        ? CONFIG_MESSAGES.layerUnreadable(layer.path, layer.error)
        : CONFIG_MESSAGES.layerIgnored(layer.path, layer.error));
    }
  }
}

/** Why a write into this layer is refused: a file that is not valid YAML, or one that cannot be read. */
export function unusableLayerMessage(layer: ConfigLayer): string {
  const error = layer.error ?? '';
  return layer.unreadable ? CONFIG_MESSAGES.unreadableFile(layer.path, error) : CONFIG_MESSAGES.brokenFile(layer.path, error);
}
