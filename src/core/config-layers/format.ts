// How a settings value is printed: `config get` (one value), the cells of `config list` / `config edit`,
// and the log (cut at CONFIG_LOG_VALUE_LIMIT characters — a value is never logged whole when longer).

import YAML from 'yaml';
import { CONFIG_ABSENT_MARK, CONFIG_LOG_VALUE_LIMIT } from '../constants-config.js';

const ELLIPSIS = '…';

/** `config get` without --json: a scalar as text, a section or a list as YAML. */
export function formatGetValue(value: unknown): string {
  if (typeof value === 'object' && value !== null) return YAML.stringify(value, { lineWidth: 0 }).trimEnd();
  return String(value);
}

/** One table cell: absent → `—`, a section or a list on one line. */
export function formatCell(found: boolean, value: unknown): string {
  if (!found) return CONFIG_ABSENT_MARK;
  if (typeof value === 'object' && value !== null) return JSON.stringify(value);
  return String(value);
}

export function logPreview(value: unknown): string {
  const text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
  return text.length > CONFIG_LOG_VALUE_LIMIT ? text.slice(0, CONFIG_LOG_VALUE_LIMIT) + ELLIPSIS : text;
}
