// The catalog of settings keys (DEC-019, DEC-017): the framework keys are read from the template
// `skills/unikit/references/config-template.yaml` itself — there is no second schema file, so a key
// added to the template joins the catalog on its own — and an extension's keys come from `settings`
// of its manifest. The catalog carries the type of a key, never a default value (REQ-014).

import path from 'path';
import YAML, { isMap, isScalar, type YAMLMap } from 'yaml';
import { getSkillsDir, readTextFile } from '../../utils/fs.js';
import { logInfo } from '../../utils/log.js';
import { loadConfig } from '../config.js';
import { getExtensionDir, loadExtensionManifest } from '../extensions.js';
import { REFERENCES_DIR_NAME } from '../constants.js';
import {
  CONFIG_BOOL_DOMAIN,
  CONFIG_DOMAIN_SEPARATOR,
  CONFIG_FORBIDDEN_SEGMENTS,
  CONFIG_KEY_SEPARATOR,
  CONFIG_LOG_COMPONENT,
  CONFIG_MESSAGES,
  CONFIG_NUMBER_RE,
  CONFIG_PLACEHOLDER_RE,
  CONFIG_TEMPLATE_FILE,
  CONFIG_TEMPLATE_SKILL,
  EXTENSIONS_SECTION,
} from '../constants-config.js';
import type { ConfigScalar } from './yaml-edit.js';

export type ConfigValueType = 'string' | 'path' | 'bool' | 'number' | 'enum';

export interface CatalogEntry {
  /** Full dotted key. */
  key: string;
  /** `untyped`: present in a file but declared nowhere. */
  type: ConfigValueType | 'untyped';
  /** `enum` only. */
  values?: string[];
  description?: string;
  origin: 'framework' | 'extension' | 'file';
  /** Owning extension name. */
  extension?: string;
}

export interface ExtensionCatalog {
  entries: CatalogEntry[];
  /** Every extension recorded in `.unikit.json`. */
  installedNames: string[];
  /** The installed extensions whose manifest has a `settings` field. */
  declaringNames: string[];
}

const PLACEHOLDER_SOURCE = /^\{\{[A-Z][A-Z0-9_]*\}\}$/;
const QUOTED_PLACEHOLDER = '"{{$1}}"';

export function frameworkTemplatePath(): string {
  return path.join(getSkillsDir(), CONFIG_TEMPLATE_SKILL, REFERENCES_DIR_NAME, CONFIG_TEMPLATE_FILE);
}

/** An inline comment `a | b | c` (two or more non-empty items, no `#`); `null` otherwise. */
function domainOf(comment: string | null | undefined): string[] | null {
  if (!comment || comment.includes('\n') || comment.includes('#')) return null;
  const values = comment.split(CONFIG_DOMAIN_SEPARATOR).map(item => item.trim());
  if (values.length < 2 || values.some(item => item.length === 0)) return null;
  return values;
}

function isBoolDomain(values: readonly string[]): boolean {
  return values.length === CONFIG_BOOL_DOMAIN.length && CONFIG_BOOL_DOMAIN.every(value => values.includes(value));
}

function typeOfLeaf(value: unknown, comment: string | null | undefined): Pick<CatalogEntry, 'type' | 'values'> {
  const domain = domainOf(comment);
  if (domain !== null) return isBoolDomain(domain) ? { type: 'bool' } : { type: 'enum', values: domain };
  if (typeof value === 'string' && PLACEHOLDER_SOURCE.test(value)) return { type: 'string' };
  if (typeof value === 'boolean') return { type: 'bool' };
  if (typeof value === 'number' && Number.isFinite(value)) return { type: 'number' };
  return { type: 'string' };
}

function collectLeaves(map: YAMLMap, prefix: string[], into: CatalogEntry[]): void {
  for (const pair of map.items) {
    const segment = String(isScalar(pair.key) ? pair.key.value : pair.key);
    const segments = [...prefix, segment];
    if (isMap(pair.value)) {
      collectLeaves(pair.value, segments, into);
    } else if (isScalar(pair.value)) {
      into.push({
        key: segments.join(CONFIG_KEY_SEPARATOR),
        ...typeOfLeaf(pair.value.value, pair.value.comment),
        origin: 'framework',
      });
    }
  }
}

/** The framework keys in the order of the template. Throws when the packaged template is unreadable. */
export async function loadFrameworkCatalog(): Promise<CatalogEntry[]> {
  const file = frameworkTemplatePath();
  const text = await readTextFile(file);
  if (text === null) throw new Error(CONFIG_MESSAGES.templateUnreadable(file));
  // A bare {{X}} would parse as a flow mapping: quote every substitution first.
  const doc = YAML.parseDocument(text.replace(CONFIG_PLACEHOLDER_RE, QUOTED_PLACEHOLDER));
  if (doc.errors.length > 0 || !isMap(doc.contents)) throw new Error(CONFIG_MESSAGES.templateUnreadable(file));
  const entries: CatalogEntry[] = [];
  collectLeaves(doc.contents, [], entries);
  return entries;
}

/** The keys the installed extensions declare in `settings`; nothing outside a project. */
export async function loadExtensionCatalog(projectDir: string | null): Promise<ExtensionCatalog> {
  const catalog: ExtensionCatalog = { entries: [], installedNames: [], declaringNames: [] };
  if (projectDir === null) return catalog;
  const config = await loadConfig(projectDir);
  for (const record of config?.extensions ?? []) {
    catalog.installedNames.push(record.name);
    const manifest = await loadExtensionManifest(getExtensionDir(projectDir, record.name));
    if (manifest?.settings === undefined) continue;
    catalog.declaringNames.push(record.name);
    for (const setting of manifest.settings) {
      catalog.entries.push({
        key: [EXTENSIONS_SECTION, record.name, setting.key].join(CONFIG_KEY_SEPARATOR),
        type: setting.type,
        ...(setting.values ? { values: [...setting.values] } : {}),
        ...(setting.description !== undefined ? { description: setting.description } : {}),
        origin: 'extension',
        extension: record.name,
      });
    }
  }
  return catalog;
}

/** Both catalogs, framework first, with one INFO line. */
export async function loadCatalog(projectDir: string | null): Promise<{ entries: CatalogEntry[]; extensions: ExtensionCatalog }> {
  const framework = await loadFrameworkCatalog();
  const extensions = await loadExtensionCatalog(projectDir);
  logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.catalog(framework.length, extensions.entries.length));
  return { entries: [...framework, ...extensions.entries], extensions };
}

export function parseConfigKey(
  key: string,
  installedNames: readonly string[],
): { ok: true; segments: string[] } | { ok: false; error: string } {
  const segments = key.split(CONFIG_KEY_SEPARATOR);
  if (key.length === 0 || segments.some(segment => segment.length === 0
    || (CONFIG_FORBIDDEN_SEGMENTS as readonly string[]).includes(segment))) {
    return { ok: false, error: CONFIG_MESSAGES.invalidKey(key) };
  }
  // DEC-024: the section of an installed extension whose name has a dot cannot be addressed by a path.
  // Ambiguous: a key under `extensions.<dotted name>.`, or one whose second segment is the first part
  // of a dotted name while no extension of that short name is installed (it may mean the dotted one).
  if (segments[0] === EXTENSIONS_SECTION && segments.length > 1) {
    const rest = segments.slice(1).join(CONFIG_KEY_SEPARATOR);
    const dotted = installedNames.find(name => name.includes(CONFIG_KEY_SEPARATOR) && (
      rest === name || rest.startsWith(name + CONFIG_KEY_SEPARATOR)
      || (name.split(CONFIG_KEY_SEPARATOR)[0] === segments[1] && !installedNames.includes(segments[1]))));
    if (dotted !== undefined) return { ok: false, error: CONFIG_MESSAGES.ambiguousKey(key, dotted) };
  }
  return { ok: true, segments };
}

export function parseCliValue(
  raw: string,
  entry: CatalogEntry | null,
): { ok: true; value: ConfigScalar } | { ok: false; error: string } {
  const type = entry?.type ?? 'untyped';
  switch (type) {
    case 'bool':
      if (raw === 'true' || raw === 'false') return { ok: true, value: raw === 'true' };
      return { ok: false, error: CONFIG_MESSAGES.expectedBool };
    case 'number':
      return CONFIG_NUMBER_RE.test(raw) ? { ok: true, value: Number(raw) } : { ok: false, error: CONFIG_MESSAGES.expectedNumber };
    case 'enum': {
      const values = entry?.values ?? [];
      return values.includes(raw) ? { ok: true, value: raw } : { ok: false, error: CONFIG_MESSAGES.expectedOneOf(values) };
    }
    case 'string':
    case 'path':
      return /[\r\n]/.test(raw) ? { ok: false, error: CONFIG_MESSAGES.oneLine } : { ok: true, value: raw };
    default:
      return parseUndeclared(raw);
  }
}

/** A key no catalog declares keeps the type its text has in YAML: `true` / `false`, a number, or a string. */
function parseUndeclared(raw: string): { ok: true; value: ConfigScalar } | { ok: false; error: string } {
  if (/[\r\n]/.test(raw)) return { ok: false, error: CONFIG_MESSAGES.oneLine };
  if ((CONFIG_BOOL_DOMAIN as readonly string[]).includes(raw)) return { ok: true, value: raw === CONFIG_BOOL_DOMAIN[0] };
  if (CONFIG_NUMBER_RE.test(raw)) return { ok: true, value: Number(raw) };
  return { ok: true, value: raw };
}

export function findCatalogEntry(catalog: readonly CatalogEntry[], key: string): CatalogEntry | null {
  return catalog.find(entry => entry.key === key) ?? null;
}
