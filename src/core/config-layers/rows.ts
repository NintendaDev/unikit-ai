// The rows `config list` prints and `config edit` shows: every key of the catalog, plus every leaf of
// either file that no catalog declares (`untyped`, origin `file`). Order: the framework keys in the
// order of the template, then the other keys of the files, then the `extensions` section grouped by
// extension name. A row carries the path segments the files use — the section of an installed
// extension whose name has a dot is grouped by its name, never found by splitting the key (DEC-024).

import { CONFIG_KEY_SEPARATOR, EXTENSIONS_SECTION } from '../constants-config.js';
import type { CatalogEntry } from './catalog.js';
import { isPlainObject, type ConfigLayers } from './layers.js';

export interface ConfigRow {
  /** Dotted key, as `config list` prints it. */
  key: string;
  /** Path of the key in the files. */
  segments: string[];
  /** First segment: the separators of the tables. */
  section: string;
  /** Owning extension, for a key under `extensions.<name>.`. */
  extension?: string;
  entry: CatalogEntry;
}

/** The path of a catalog entry in the files; an extension's key is split after its name. */
export function entrySegments(entry: CatalogEntry): string[] {
  if (entry.extension === undefined) return entry.key.split(CONFIG_KEY_SEPARATOR);
  const prefix = [EXTENSIONS_SECTION, entry.extension].join(CONFIG_KEY_SEPARATOR) + CONFIG_KEY_SEPARATOR;
  return [EXTENSIONS_SECTION, entry.extension, ...entry.key.slice(prefix.length).split(CONFIG_KEY_SEPARATOR)];
}

function collectLeafPaths(value: unknown, prefix: string[], into: string[][]): void {
  if (!isPlainObject(value)) {
    if (prefix.length > 0) into.push(prefix);
    return;
  }
  for (const [key, child] of Object.entries(value)) collectLeafPaths(child, [...prefix, key], into);
}

function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function collectConfigRows(catalog: readonly CatalogEntry[], layers: ConfigLayers): ConfigRow[] {
  const rows: ConfigRow[] = [];
  const seen = new Set<string>();
  const add = (segments: string[], entry: CatalogEntry): void => {
    const id = JSON.stringify(segments);
    if (seen.has(id)) return;
    seen.add(id);
    const extension = segments[0] === EXTENSIONS_SECTION && segments.length > 2 ? segments[1] : undefined;
    rows.push({
      key: segments.join(CONFIG_KEY_SEPARATOR),
      segments,
      section: segments[0],
      ...(extension !== undefined ? { extension } : {}),
      entry,
    });
  };
  const fileEntry = (segments: string[]): CatalogEntry => ({
    key: segments.join(CONFIG_KEY_SEPARATOR),
    type: 'untyped',
    origin: 'file',
    ...(segments[0] === EXTENSIONS_SECTION && segments.length > 2 ? { extension: segments[1] } : {}),
  });

  const leaves: string[][] = [];
  for (const layer of [layers.project, layers.global]) collectLeafPaths(layer?.data ?? null, [], leaves);

  for (const entry of catalog) {
    if (entry.origin === 'framework') add(entrySegments(entry), entry);
  }
  for (const segments of leaves) {
    if (segments[0] !== EXTENSIONS_SECTION) add(segments, fileEntry(segments));
  }

  const extensionEntries = catalog.filter(entry => entry.origin === 'extension');
  const names = new Set<string>(extensionEntries.map(entry => entry.extension as string));
  for (const segments of leaves) {
    if (segments[0] === EXTENSIONS_SECTION && segments.length > 1) names.add(segments[1]);
  }
  for (const name of [...names].sort(codeUnitCompare)) {
    for (const entry of extensionEntries) {
      if (entry.extension === name) add(entrySegments(entry), entry);
    }
    for (const segments of leaves) {
      if (segments[0] === EXTENSIONS_SECTION && segments[1] === name) add(segments, fileEntry(segments));
    }
  }
  // `extensions: x` or `extensions.<name>: x` — a value where a section belongs — is still shown.
  for (const segments of leaves) {
    if (segments[0] === EXTENSIONS_SECTION && segments.length <= 2) add(segments, fileEntry(segments));
  }
  return rows;
}
