// The one way the CLI writes a settings file (ADR-0002 Follow-up, RISK-001): a text edit at the range
// of one node. Re-serialising the document would move the aligned comments of the template, so the
// text changes in exactly one place and everything else stays byte for byte — comments, blank lines,
// alignment, quoting of other values, `\r\n`. Every edit is checked before it is returned: the result
// parses, the key holds the new value and every other setting is unchanged. Only
// `writeConfigTextAtomic` touches the disk.

import fs from 'fs-extra';
import path from 'path';
import YAML, { isCollection, isMap, isScalar, type Document, type Pair, type YAMLMap } from 'yaml';
import { logInfo } from '../../utils/log.js';
import {
  BYTE_ORDER_MARK,
  CONFIG_KEY_SEPARATOR,
  CONFIG_LOG_COMPONENT,
  CONFIG_MESSAGES,
  CONFIG_PLAIN_KEY_SEGMENT,
  CONFIG_WRITE_ATTEMPTS,
  CONFIG_WRITE_RETRY_CODES,
  CONFIG_WRITE_RETRY_DELAY_MS,
} from '../constants-config.js';
import { isPlainObject } from './layers.js';

export type ConfigScalar = string | number | boolean;
export type ConfigEditErrorCode = 'parse' | 'not-a-mapping' | 'section' | 'flow-style' | 'verify';

export class ConfigEditError extends Error {
  constructor(readonly code: ConfigEditErrorCode, message: string) {
    super(message);
    this.name = 'ConfigEditError';
  }
}

/** The file could not be written (a folder in the way, no permission, held by another process). */
export class ConfigWriteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigWriteError';
  }
}

/** The error codes are a typed union, not texts: every message comes from CONFIG_MESSAGES. */
function editError(code: ConfigEditErrorCode, message: string): ConfigEditError {
  return new ConfigEditError(code, message);
}

const LINE_BREAK = /[\r\n]/;
const INDENT_STEP = 2;
const KEY_VALUE_SEPARATOR = ':';

export function renderScalar(value: ConfigScalar): string {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (LINE_BREAK.test(value)) throw editError('verify', CONFIG_MESSAGES.oneLine);
  // lineWidth 0: a long value is never folded onto a second line.
  const rendered = YAML.stringify(value, { lineWidth: 0 }).trimEnd();
  if (LINE_BREAK.test(rendered)) throw editError('verify', CONFIG_MESSAGES.oneLine);
  return rendered;
}

/** True when YAML reads the plain text back as the same string (`null`, `true`, `1e3`, `0x10` it does not). */
function readsAsItself(segment: string): boolean {
  try {
    return YAML.parse(segment) === segment;
  } catch {
    return false;
  }
}

export function renderKey(segment: string): string {
  return CONFIG_PLAIN_KEY_SEGMENT.test(segment) && readsAsItself(segment) ? segment : JSON.stringify(segment);
}

// --- Text positions ---

/** Start of the line holding `offset`; a byte order mark before the first line is not part of it. */
function lineStart(text: string, offset: number): number {
  const start = text.lastIndexOf('\n', offset - 1) + 1;
  return start === 0 && text.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK.length : start;
}

/** Offset right after the line break that ends the line holding `offset` (the text end if none). */
function afterLine(text: string, offset: number): number {
  const lineBreak = text.indexOf('\n', offset);
  return lineBreak === -1 ? text.length : lineBreak + 1;
}

function columnOf(text: string, offset: number): number {
  return offset - lineStart(text, offset);
}

function eolOf(text: string): string {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

// --- Document walk ---

function parseForEdit(text: string): Document.Parsed {
  const doc = YAML.parseDocument(text, { keepSourceTokens: true });
  if (doc.errors.length > 0) throw editError('parse', doc.errors[0].message.split('\n')[0]);
  return doc;
}

function keyText(pair: Pair): string {
  return String(isScalar(pair.key) ? pair.key.value : pair.key);
}

function keyRange(pair: Pair): [number, number, number] {
  return (pair.key as { range: [number, number, number] }).range;
}

function valueRange(pair: Pair): [number, number, number] | undefined {
  return (pair.value as { range?: [number, number, number] } | null)?.range;
}

/** `key:` with nothing after the colon (a comment may follow). */
function isEmptyValue(pair: Pair): boolean {
  if (pair.value === null || pair.value === undefined) return true;
  const range = valueRange(pair);
  return isScalar(pair.value) && pair.value.value === null && (range === undefined || range[0] === range[1]);
}

/**
 * Offset right after the last line that belongs to a pair: the key line of an empty value, the last
 * line of a scalar (its inline comment included), the end of the last pair of a nested section. Never
 * the node end of the library, which runs over the comments and blank lines that follow a value.
 */
function pairEnd(text: string, pair: Pair): number {
  const key = keyRange(pair);
  if (isEmptyValue(pair)) return afterLine(text, key[0]);
  if (isMap(pair.value) && !pair.value.flow && pair.value.items.length > 0) {
    return pairEnd(text, pair.value.items[pair.value.items.length - 1]);
  }
  const range = valueRange(pair);
  return afterLine(text, Math.max((range?.[1] ?? key[1]) - 1, key[0]));
}

function prefixOf(segments: readonly string[], depth: number): string {
  return depth === 0 ? CONFIG_MESSAGES.fileRoot : segments.slice(0, depth).join(CONFIG_KEY_SEPARATOR);
}

type Location =
  | { kind: 'found'; pair: Pair }
  /** `segments[index..]` are missing from `map` (`null`: the document is empty). */
  | { kind: 'missing'; map: YAMLMap | null; index: number }
  /** `parent` is `key:` with an empty value; `segments[index..]` go under it. */
  | { kind: 'missing-under-empty'; parent: Pair; index: number };

function locate(doc: Document.Parsed, segments: readonly string[]): Location {
  let node: unknown = doc.contents;
  for (let i = 0; i < segments.length; i++) {
    if (i === 0 && node === null) return { kind: 'missing', map: null, index: 0 };
    if (!isMap(node)) throw editError('not-a-mapping', CONFIG_MESSAGES.notSection(prefixOf(segments, i)));
    if (node.flow) throw editError('flow-style', CONFIG_MESSAGES.flowStyle(prefixOf(segments, i)));

    const pair = node.items.find(item => keyText(item) === segments[i]);
    if (!pair) return { kind: 'missing', map: node, index: i };
    if (i === segments.length - 1) return { kind: 'found', pair };
    if (isEmptyValue(pair)) return { kind: 'missing-under-empty', parent: pair, index: i + 1 };
    node = pair.value;
  }
  throw editError('verify', CONFIG_MESSAGES.verifyChanged);
}

// --- Verification ---

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

function toData(doc: Document): Record<string, unknown> {
  const data = doc.toJS() as unknown;
  return isPlainObject(data) ? data : {};
}

function cloneData(data: Record<string, unknown>): Record<string, unknown> {
  return structuredClone(data);
}

function verifyResult(result: string, expected: Record<string, unknown>): void {
  const after = YAML.parseDocument(result);
  if (after.errors.length > 0) {
    throw editError('verify', CONFIG_MESSAGES.verifyUnreadable(after.errors[0].message.split('\n')[0]));
  }
  if (!deepEqual(toData(after), expected)) throw editError('verify', CONFIG_MESSAGES.verifyChanged);
}

function withValue(data: Record<string, unknown>, segments: readonly string[], value: ConfigScalar): Record<string, unknown> {
  const expected = cloneData(data);
  let current = expected;
  for (const segment of segments.slice(0, -1)) {
    if (!isPlainObject(current[segment])) current[segment] = {};
    current = current[segment] as Record<string, unknown>;
  }
  current[segments[segments.length - 1]] = value;
  return expected;
}

function withoutValue(data: Record<string, unknown>, segments: readonly string[]): Record<string, unknown> {
  const expected = cloneData(data);
  const chain: Record<string, unknown>[] = [expected];
  for (const segment of segments.slice(0, -1)) chain.push(chain[chain.length - 1][segment] as Record<string, unknown>);
  delete chain[chain.length - 1][segments[segments.length - 1]];
  // A section left without keys goes too, up to (not including) the root.
  for (let depth = segments.length - 1; depth >= 1; depth--) {
    const section = chain[depth];
    if (Object.keys(section).length > 0) break;
    delete chain[depth - 1][segments[depth - 1]];
  }
  return expected;
}

function logEdit(segments: readonly string[], kind: string, offset: number): void {
  logInfo(CONFIG_LOG_COMPONENT, CONFIG_MESSAGES.edit(segments.join(CONFIG_KEY_SEPARATOR), kind, offset));
}

// --- Edits ---

/** New lines for `rest` under a map whose keys stand at column `indent`; the last one carries the value. */
function insertionBlock(rest: readonly string[], indent: number, rendered: string, eol: string): string {
  return rest
    .map((segment, j) => `${' '.repeat(indent + INDENT_STEP * j)}${renderKey(segment)}${KEY_VALUE_SEPARATOR}${j === rest.length - 1 ? ` ${rendered}` : ''}`)
    .join(eol) + eol;
}

function insertAt(text: string, offset: number, block: string, eol: string): string {
  const needsBreak = offset === text.length && text.length > 0 && !text.endsWith('\n');
  return splice(text, offset, offset, (needsBreak ? eol : '') + block);
}

export function setValueInText(text: string, segments: readonly string[], value: ConfigScalar): string {
  const doc = parseForEdit(text);
  const eol = eolOf(text);
  const rendered = renderScalar(value);
  const location = locate(doc, segments);
  let result: string;

  if (location.kind === 'found') {
    const { pair } = location;
    if (isCollection(pair.value)) {
      throw editError('section', CONFIG_MESSAGES.isSection(segments.join(CONFIG_KEY_SEPARATOR)));
    }
    const range = valueRange(pair);
    if (!isEmptyValue(pair) && range !== undefined) {
      const current = text.slice(range[0], range[1]);
      if (current === rendered || (isScalar(pair.value) && pair.value.value === value)) return text;
      // A block scalar (`key: |`) ends with its line break: the break stays, the next key keeps its line.
      const trailingBreaks = /(?:\r?\n)+$/.exec(current)?.[0] ?? '';
      result = splice(text, range[0], range[1], rendered + trailingBreaks);
      logEdit(segments, 'replace', range[0]);
    } else {
      // `key:` or `key:   # comment` — the value goes right after the colon, the rest of the line stays.
      const colon = text.indexOf(KEY_VALUE_SEPARATOR, keyRange(pair)[1]);
      result = splice(text, colon + 1, colon + 1, ` ${rendered}`);
      logEdit(segments, 'insert', colon + 1);
    }
  } else if (location.kind === 'missing-under-empty') {
    const keyStart = keyRange(location.parent)[0];
    const offset = afterLine(text, keyStart);
    const block = insertionBlock(segments.slice(location.index), columnOf(text, keyStart) + INDENT_STEP, rendered, eol);
    result = insertAt(text, offset, block, eol);
    logEdit(segments, 'insert', offset);
  } else {
    const { map, index } = location;
    const isRoot = map === null || map === doc.contents;
    const indent = map === null || map.items.length === 0 ? 0 : columnOf(text, keyRange(map.items[0])[0]);
    const offset = isRoot || map === null ? text.length : pairEnd(text, map.items[map.items.length - 1]);
    result = insertAt(text, offset, insertionBlock(segments.slice(index), indent, rendered, eol), eol);
    logEdit(segments, 'insert', offset);
  }

  verifyResult(result, withValue(toData(doc), segments, value));
  return result;
}

/** Locate an existing key without inserting; `null` when any segment is missing or not a section. */
function findPair(doc: Document.Parsed, segments: readonly string[]): Pair | null {
  try {
    const location = locate(doc, segments);
    return location.kind === 'found' ? location.pair : null;
  } catch (error) {
    if (error instanceof ConfigEditError && error.code === 'not-a-mapping') return null;
    throw error;
  }
}

function removePairLines(text: string, pair: Pair): { text: string; offset: number } {
  const start = lineStart(text, keyRange(pair)[0]);
  return { text: splice(text, start, pairEnd(text, pair), ''), offset: start };
}

function isEmptySection(pair: Pair): boolean {
  return isEmptyValue(pair) || (isMap(pair.value) && pair.value.items.length === 0);
}

export function unsetValueInText(text: string, segments: readonly string[]): { text: string; removed: boolean } {
  const doc = parseForEdit(text);
  const pair = findPair(doc, segments);
  if (pair === null) return { text, removed: false };
  // A whole section is not removed by one command, as `set` never writes one.
  if (isMap(pair.value)) {
    throw editError('section', CONFIG_MESSAGES.isSection(segments.join(CONFIG_KEY_SEPARATOR)));
  }

  const removal = removePairLines(text, pair);
  let result = removal.text;
  logEdit(segments, 'unset', removal.offset);

  // A section left without keys is removed too, up to the root.
  for (let depth = segments.length - 1; depth >= 1; depth--) {
    const parent = findPair(parseForEdit(result), segments.slice(0, depth));
    if (parent === null || !isEmptySection(parent)) break;
    const parentRemoval = removePairLines(result, parent);
    result = parentRemoval.text;
    logEdit(segments.slice(0, depth), 'unset', parentRemoval.offset);
  }

  verifyResult(result, withoutValue(toData(doc), segments));
  return { text: result, removed: true };
}

function errorReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRetryable(error: unknown): boolean {
  const code = (error as { code?: string }).code;
  return code !== undefined && (CONFIG_WRITE_RETRY_CODES as readonly string[]).includes(code);
}

/** The rename that ends the write, tried again while another process holds the file (Windows). */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      if (attempt >= CONFIG_WRITE_ATTEMPTS || !isRetryable(error)) throw error;
      await new Promise(resolve => setTimeout(resolve, CONFIG_WRITE_RETRY_DELAY_MS));
    }
  }
}

/**
 * Write through a temporary file and a rename, so a reader never sees half a file. A symbolic link
 * (a dotfile manager's `~/.unikit/config.yaml`) is written through: its target changes, the link
 * stays. Any failure is a ConfigWriteError and leaves no temporary file.
 */
export async function writeConfigTextAtomic(filePath: string, text: string): Promise<void> {
  let target = filePath;
  try {
    target = await fs.realpath(filePath);
  } catch {
    // no file yet: written where it was asked for
  }
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.ensureDir(path.dirname(target));
    await fs.writeFile(tmp, text, 'utf8');
    await renameWithRetry(tmp, target);
  } catch (error) {
    await fs.remove(tmp).catch(() => undefined);
    throw new ConfigWriteError(CONFIG_MESSAGES.writeFailed(filePath, errorReason(error)));
  }
}
