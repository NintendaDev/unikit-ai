import { BRIDGES_NONE, BRIDGES_SEPARATOR, ENGINE_SET_MESSAGES } from '../../core/constants-engine-set.js';

// The `--bridges` option of `unikit-ai engine set`: a comma list of bridge file ids of the new
// engine's catalog, or `none`. A pure function; the command prints the error and exits with 3.

export type BridgesOption = { ok: true; ids: string[] } | { ok: false; error: string };

/** Parse `--bridges`: comma list of bridge file ids of the catalog, or `none` (case-insensitive). */
export function parseBridgesOption(raw: string, catalogIds: readonly string[]): BridgesOption {
  const trimmed = raw.trim();
  if (trimmed.toLowerCase() === BRIDGES_NONE) return { ok: true, ids: [] };

  const items = trimmed.split(BRIDGES_SEPARATOR).map(item => item.trim());
  if (items.some(item => item.length === 0)) return { ok: false, error: ENGINE_SET_MESSAGES.bridgesEmptyItem };
  if (items.some(item => item.toLowerCase() === BRIDGES_NONE)) return { ok: false, error: ENGINE_SET_MESSAGES.bridgesNoneMixed };

  const ids: string[] = [];
  for (const item of items) {
    if (!catalogIds.includes(item)) return { ok: false, error: ENGINE_SET_MESSAGES.bridgesUnknown(item, catalogIds) };
    if (!ids.includes(item)) ids.push(item);
  }
  return { ok: true, ids };
}
