import { getAllEngineIds } from './engines.js';
import {
  ENGINE_BLOCK_END_MARKER,
  ENGINE_BLOCK_EXCLUDE_PREFIX,
  ENGINE_BLOCK_ID_SEPARATOR,
  ENGINE_BLOCK_START_FRAGMENT,
  ENGINE_FILTER_LOG_COMPONENT,
  ENGINE_FILTER_MESSAGES,
  ENGINE_FILTER_NO_ENGINE_LABEL,
} from './constants-engine-files.js';
import { logInfo } from '../utils/log.js';

// Markdown preprocessor that keeps or drops blocks guarded by
// <!-- unikit:engines <ids> --> / <!-- unikit:engines-end --> markers by the engine of the project.
// The syntax follows the agent filter (`agent-filter.ts`), but the closing marker is its own, so an
// engine block nests inside an agent block and the other way round: the agent filter runs first and
// an engine marker is an ordinary line for it. A block matches the EXACT engine id — there is no
// inheritance here (`godot` does not match `godot-net`; inheritance is a file-level rule of
// `engine-files.ts`). An id this build does not know is not an error: an including block naming it
// drops, an excluding one stays, and the id is reported in `unknownIds` (acceptance warns about it).
// YAML frontmatter is split off and passed through unchanged.

const FRONTMATTER_RE = /^---\n[\s\S]*?\n---\n/;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const START_STANDALONE_RE = new RegExp(`^\\s*${escapeRegExp(ENGINE_BLOCK_START_FRAGMENT)}([^>]+) -->\\s*$`);
const END_STANDALONE_RE = new RegExp(`^\\s*${escapeRegExp(ENGINE_BLOCK_END_MARKER)}\\s*$`);
const START_ANYWHERE_RE = new RegExp(`${escapeRegExp(ENGINE_BLOCK_START_FRAGMENT)}([^>]+) -->`, 'g');

export interface EngineFilterResult {
  content: string;
  /** Ids named in markers that are not keys of ENGINE_REGISTRY, unique, in order of appearance. */
  unknownIds: string[];
}

interface EngineBlock {
  ids: string[];
  exclude: boolean;
}

function parseBlockIds(raw: string, line: number): EngineBlock {
  const tokens = raw.split(ENGINE_BLOCK_ID_SEPARATOR).map(token => token.trim());
  if (tokens.length === 0 || tokens.some(token => token.length === 0)) {
    throw new Error(ENGINE_FILTER_MESSAGES.emptyList(line));
  }
  const excluded = tokens.filter(token => token.startsWith(ENGINE_BLOCK_EXCLUDE_PREFIX));
  if (excluded.length > 0 && excluded.length < tokens.length) {
    throw new Error(ENGINE_FILTER_MESSAGES.mixed(line));
  }
  const ids = tokens.map(token => token.startsWith(ENGINE_BLOCK_EXCLUDE_PREFIX)
    ? token.slice(ENGINE_BLOCK_EXCLUDE_PREFIX.length).trim()
    : token);
  if (ids.some(id => id.length === 0)) {
    throw new Error(ENGINE_FILTER_MESSAGES.emptyList(line));
  }
  return { ids, exclude: excluded.length > 0 };
}

function keepsBlock(block: EngineBlock, engineId: string | undefined): boolean {
  if (engineId === undefined) return block.exclude;
  const listed = block.ids.includes(engineId);
  return block.exclude ? !listed : listed;
}

function assertStandalone(line: string, lineNo: number): void {
  if (line.includes(ENGINE_BLOCK_START_FRAGMENT) && !START_STANDALONE_RE.test(line)) {
    throw new Error(ENGINE_FILTER_MESSAGES.inline(lineNo));
  }
  if (line.includes(ENGINE_BLOCK_END_MARKER) && !END_STANDALONE_RE.test(line)) {
    throw new Error(ENGINE_FILTER_MESSAGES.inline(lineNo));
  }
}

/**
 * Keep the engine blocks that match `engineId` (exact id) and drop the others; marker lines are
 * always removed. `engineId === undefined` drops every including block and keeps every excluding one.
 * Throws `engine-filter: …` on a syntax error (inline marker, empty list, mixed list, nesting,
 * an end without a start, an unclosed block). Without markers the input string is returned as is.
 */
export function applyEngineFilter(content: string, engineId: string | undefined): EngineFilterResult {
  const fmMatch = content.match(FRONTMATTER_RE);
  const frontmatter = fmMatch ? fmMatch[0] : '';
  const body = content.slice(frontmatter.length);

  if (!body.includes(ENGINE_BLOCK_START_FRAGMENT) && !body.includes(ENGINE_BLOCK_END_MARKER)) {
    return { content, unknownIds: [] };
  }

  const known = new Set(getAllEngineIds());
  const unknownIds: string[] = [];
  const lines = body.split('\n');
  const out: string[] = [];
  let open: { block: EngineBlock; line: number; keep: boolean } | null = null;
  let kept = 0;
  let dropped = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const lineNo = i + 1;
    assertStandalone(line, lineNo);

    const start = line.match(START_STANDALONE_RE);
    if (start) {
      if (open) throw new Error(ENGINE_FILTER_MESSAGES.nested(lineNo));
      const block = parseBlockIds(start[1], lineNo);
      for (const id of block.ids) {
        if (!known.has(id) && !unknownIds.includes(id)) unknownIds.push(id);
      }
      const keep = keepsBlock(block, engineId);
      if (keep) kept++; else dropped++;
      open = { block, line: lineNo, keep };
      continue;
    }

    if (END_STANDALONE_RE.test(line)) {
      if (!open) throw new Error(ENGINE_FILTER_MESSAGES.endWithoutStart(lineNo));
      open = null;
      continue;
    }

    if (!open || open.keep) out.push(line);
  }

  if (open) throw new Error(ENGINE_FILTER_MESSAGES.unclosed(open.line));

  let processedBody = out.join('\n');
  if (kept + dropped > 0) {
    processedBody = processedBody.replace(/\n{3,}/g, '\n\n');
    logInfo(
      ENGINE_FILTER_LOG_COMPONENT,
      ENGINE_FILTER_MESSAGES.summary(kept, dropped, engineId ?? ENGINE_FILTER_NO_ENGINE_LABEL),
    );
  }

  return { content: frontmatter + processedBody, unknownIds };
}

/**
 * @public Used by the unit tests and by the acceptance of an extension.
 * Every engine id named in the start markers of the body (exclusion prefix removed), unique, in order
 * of appearance. Checks no syntax and never throws — acceptance of an extension uses it to warn
 * about ids this build does not know.
 */
export function findEngineBlockIds(content: string): string[] {
  const fmMatch = content.match(FRONTMATTER_RE);
  const body = fmMatch ? content.slice(fmMatch[0].length) : content;
  const ids: string[] = [];
  for (const match of body.matchAll(START_ANYWHERE_RE)) {
    for (const token of match[1].split(ENGINE_BLOCK_ID_SEPARATOR)) {
      let id = token.trim();
      if (id.startsWith(ENGINE_BLOCK_EXCLUDE_PREFIX)) id = id.slice(ENGINE_BLOCK_EXCLUDE_PREFIX.length).trim();
      if (id.length > 0 && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}
