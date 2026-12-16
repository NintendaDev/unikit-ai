// The model of the `config edit` table (DEC-015): one edited file, the other file read-only, and the
// value in effect recomputed with the unsaved changes applied — before anything is saved. Pure
// functions over the layers; the command (`cli/commands/config-edit.ts`) asks and writes.

import {
  CONFIG_ABSENT_MARK,
  CONFIG_EDIT_EDITED_MARK,
  CONFIG_EDIT_EXTENSION_INDENT,
  CONFIG_EDIT_MESSAGES,
  CONFIG_LIST_COLUMNS,
  CONFIG_MESSAGES,
} from '../constants-config.js';
import type { CatalogEntry } from './catalog.js';
import { formatCell } from './format.js';
import { getAtPath, isPlainObject, resolveValue, type ConfigLayers, type ConfigSource } from './layers.js';
import { collectConfigRows } from './rows.js';
import type { ConfigScalar } from './yaml-edit.js';

export type EditTarget = 'project' | 'global';
export type PendingChange = { kind: 'set'; value: ConfigScalar } | { kind: 'unset' };

export interface EditRow {
  key: string;
  /** First key segment, for the separators. */
  section: string;
  segments: string[];
  /** Owning extension of a key under `extensions.<name>.`. */
  extension?: string;
  entry: CatalogEntry;
  /** Value in the edited file, the pending change applied. */
  edit: { set: boolean; value: unknown };
  /** The read-only file; null outside a project. */
  other: { set: boolean; value: unknown } | null;
  effective: { value: unknown; source: ConfigSource };
  dirty: boolean;
}

export interface EditWidths {
  key: number;
  edit: number;
  other: number;
}

const COLUMN_GAP = '  ';

function setAt(data: Record<string, unknown>, segments: readonly string[], change: PendingChange): void {
  let current = data;
  for (const segment of segments.slice(0, -1)) {
    if (!isPlainObject(current[segment])) {
      if (change.kind === 'unset') return;
      current[segment] = {};
    }
    current = current[segment] as Record<string, unknown>;
  }
  const last = segments[segments.length - 1];
  if (change.kind === 'set') current[last] = change.value;
  else delete current[last];
}

/** The layers with the pending changes applied to the edited file. */
function withPending(
  layers: ConfigLayers,
  target: EditTarget,
  rows: readonly { key: string; segments: string[] }[],
  pending: ReadonlyMap<string, PendingChange>,
): ConfigLayers {
  const source = target === 'project' ? layers.project?.data : layers.global.data;
  const data = structuredClone(source ?? {}) as Record<string, unknown>;
  for (const row of rows) {
    const change = pending.get(row.key);
    if (change) setAt(data, row.segments, change);
  }
  if (target === 'project' && layers.project) return { ...layers, project: { ...layers.project, data } };
  return { ...layers, global: { ...layers.global, data } };
}

export function buildEditRows(
  catalog: readonly CatalogEntry[],
  layers: ConfigLayers,
  target: EditTarget,
  inProject: boolean,
  pending: ReadonlyMap<string, PendingChange>,
): EditRow[] {
  const rows = collectConfigRows(catalog, layers);
  const applied = withPending(layers, target, rows, pending);
  const visible: ConfigLayers = inProject ? applied : { project: null, global: applied.global };
  const editedData = target === 'project' ? applied.project?.data ?? null : applied.global.data;
  const otherData = target === 'project' ? layers.global.data : layers.project?.data ?? null;

  return rows.map(row => {
    const edit = getAtPath(editedData, row.segments);
    const other = inProject ? getAtPath(otherData, row.segments) : null;
    return {
      key: row.key,
      section: row.section,
      segments: row.segments,
      ...(row.extension !== undefined ? { extension: row.extension } : {}),
      entry: row.entry,
      edit: { set: edit.found, value: edit.value },
      other: other === null ? null : { set: other.found, value: other.value },
      effective: resolveValue(visible, row.segments),
      dirty: pending.has(row.key),
    };
  });
}

/** What removing the key from the edited file leaves in effect. */
export function removalEffect(row: EditRow, target: EditTarget): string {
  if (row.other?.set) {
    const value = formatCell(true, row.other.value);
    return target === 'project' ? CONFIG_EDIT_MESSAGES.effectGlobal(value) : CONFIG_EDIT_MESSAGES.effectProject(value);
  }
  return CONFIG_EDIT_MESSAGES.effectDefault;
}

function keyLabel(row: EditRow): string {
  return row.extension !== undefined ? CONFIG_EDIT_EXTENSION_INDENT + row.key : row.key;
}

function effectiveLabel(row: EditRow): string {
  return row.effective.source === 'unset'
    ? CONFIG_ABSENT_MARK
    : CONFIG_MESSAGES.effective(formatCell(true, row.effective.value), row.effective.source);
}

function editCell(row: EditRow): string {
  return formatCell(row.edit.set, row.edit.value);
}

function otherCell(row: EditRow): string {
  return formatCell(row.other?.set ?? false, row.other?.value);
}

function titles(target: EditTarget): { edit: string; other: string } {
  const edited = target === 'project' ? CONFIG_LIST_COLUMNS.project : CONFIG_LIST_COLUMNS.global;
  const other = target === 'project' ? CONFIG_LIST_COLUMNS.global : CONFIG_LIST_COLUMNS.project;
  return { edit: edited + CONFIG_EDIT_EDITED_MARK, other };
}

export function computeWidths(rows: readonly EditRow[], target: EditTarget): EditWidths {
  const head = titles(target);
  return {
    key: Math.max(CONFIG_LIST_COLUMNS.key.length, ...rows.map(row => keyLabel(row).length)),
    edit: Math.max(head.edit.length, ...rows.map(row => editCell(row).length)),
    other: Math.max(head.other.length, ...rows.map(row => otherCell(row).length)),
  };
}

export function formatRowLabel(row: EditRow, widths: EditWidths): string {
  const cells = [keyLabel(row).padEnd(widths.key), editCell(row).padEnd(widths.edit)];
  if (row.other !== null) cells.push(otherCell(row).padEnd(widths.other));
  cells.push(effectiveLabel(row));
  return cells.join(COLUMN_GAP) + (row.dirty ? CONFIG_EDIT_MESSAGES.unsavedMark : '');
}

export function formatHeader(target: EditTarget, inProject: boolean, widths: EditWidths): string {
  const head = titles(target);
  const cells = [CONFIG_LIST_COLUMNS.key.padEnd(widths.key), head.edit.padEnd(widths.edit)];
  if (inProject) cells.push(head.other.padEnd(widths.other));
  cells.push(CONFIG_LIST_COLUMNS.effective);
  return cells.join(COLUMN_GAP);
}

/** The separator text before a row, or null when the row continues the group above. */
export function groupTitle(row: EditRow, previous: EditRow | null): string | null {
  if (row.extension !== undefined) {
    return previous?.extension === row.extension ? null : CONFIG_EDIT_MESSAGES.extensionSection(row.extension);
  }
  return previous !== null && previous.extension === undefined && previous.section === row.section
    ? null
    : CONFIG_EDIT_MESSAGES.section(row.section);
}
