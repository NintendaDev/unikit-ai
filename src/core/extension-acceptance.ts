// Checks of an accepted extension (REQ-005, REQ-006, REQ-022, DEC-010, DEC-026, ADR-0003 Decision 3).
// Run once, over the copy just written into `.unikit/extensions/<name>/`, only when the copy is
// (re)written — `extension add`, `extension update`, `update` with a new version or `--force`. A plain
// `update` and `extension select` never reach this, so an author sees each finding once per accepted
// version. A finding is a WARN line; nothing here ever stops an install.

import path from 'path';
import { listFilesRecursive, readTextFile } from '../utils/fs.js';
import { logInfo } from '../utils/log.js';
import type { ExtensionManifest } from './extensions.js';
import { collectPointInjectionFiles, isPointInjection, relativePathError } from './extension-injections-schema.js';
import { planEngineOverlay } from './engine-files.js';
import { applyEngineFilter, findEngineBlockIds } from './engine-filter.js';
import { isKnownEngineId } from './engines.js';
import { ENGINES_DIR_NAME } from './constants-engine-files.js';
import {
  EXTENSION_ENGINE_BLOCK_PROBE_ENGINE,
  EXTENSION_PACKAGE_LOG_COMPONENT,
  EXTENSION_PACKAGE_MESSAGES,
  EXTENSION_PATH_SCAN_EXTENSIONS,
  EXTENSION_PATH_SUFFIX_RE,
  EXTENSION_PATH_TEMPLATE_CHARS,
  EXTENSION_PATH_VARIABLE_CHARS,
} from './constants-extension-package.js';

export type AcceptanceFindingKind =
  | 'path-not-installed'
  | 'unknown-engine-dir'
  | 'skill-md-in-engines'
  | 'unknown-engine-id'
  | 'engine-block-error';

export interface AcceptanceFinding {
  kind: AcceptanceFindingKind;
  message: string;
}

/** Order of the kinds in the report: the order of the checks. */
const KIND_ORDER: readonly AcceptanceFindingKind[] = [
  'unknown-engine-dir', 'skill-md-in-engines', 'engine-block-error', 'unknown-engine-id', 'path-not-installed',
];

const MARKDOWN_EXTENSION = '.md';
const TRAILING_SLASHES = /\/+$/;
/** Trailing punctuation of a path written at the end of a sentence (`…/x.py.`, `…/x.py:`). */
const TRAILING_PUNCTUATION = /[.:]+$/;
const PATH_CHARS = String.raw`[^\s\x60'"()<>\[\]{}|,;*]*`;
/** Either separator: a path written on Windows uses `\`. */
const SEPARATOR = String.raw`[\\/]`;
/** Label of a path that is the subject of a check, not a real file (`relativePathError`). */
const SKILL_PATH_SUBJECT = 'skill path';

interface SortableFinding extends AcceptanceFinding {
  sortKey: string;
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function normalizeNamed(value: string): string {
  return path.posix.normalize(value.replaceAll('\\', '/')).replace(TRAILING_SLASHES, '');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function codeUnitCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Skill folders of the FULL manifest: `skills[]` and the keys of `replaces` — only those inside the extension. */
function skillPathsOf(manifest: ExtensionManifest): string[] {
  return [...new Set([...(manifest.skills ?? []), ...Object.keys(manifest.replaces ?? {})]
    .filter(skillPath => relativePathError(skillPath, SKILL_PATH_SUBJECT) === null)
    .map(normalizeNamed))];
}

/** Step 1: unknown `engines/<dir>/` and `engines/<id>/SKILL.md` of every skill folder. */
async function checkEngineDirs(extensionDir: string, skillPaths: string[]): Promise<SortableFinding[]> {
  const findings: SortableFinding[] = [];
  for (const skillPath of skillPaths) {
    const plan = await planEngineOverlay(path.join(extensionDir, skillPath), undefined);
    for (const dir of plan.unknownEngineDirs) {
      const rel = `${skillPath}/${ENGINES_DIR_NAME}/${dir}/`;
      findings.push({ kind: 'unknown-engine-dir', message: EXTENSION_PACKAGE_MESSAGES.unknownEngineDir(rel), sortKey: rel });
    }
    for (const file of plan.forbiddenSkillMd) {
      const rel = `${skillPath}/${file}`;
      findings.push({ kind: 'skill-md-in-engines', message: EXTENSION_PACKAGE_MESSAGES.skillMdInEngines(rel), sortKey: rel });
    }
  }
  return findings;
}

/** Texts that may carry engine blocks: every `.md` under a skill folder, subagent files, injection files. */
async function engineBlockTexts(extensionDir: string, manifest: ExtensionManifest, skillPaths: string[]): Promise<string[]> {
  const files = new Set<string>();
  for (const skillPath of skillPaths) {
    for (const abs of await listFilesRecursive(path.join(extensionDir, skillPath))) {
      if (abs.toLowerCase().endsWith(MARKDOWN_EXTENSION)) files.add(toPosix(path.relative(extensionDir, abs)));
    }
  }
  for (const subagent of manifest.subagents ?? []) files.add(normalizeNamed(subagent));
  const injections = manifest.injections ?? [];
  for (const file of collectPointInjectionFiles(injections)) files.add(normalizeNamed(file));
  for (const injection of injections) {
    if (!isPointInjection(injection)) files.add(normalizeNamed(injection.file));
  }
  return [...files].sort(codeUnitCompare);
}

/** Step 2: syntax of the engine blocks and the ids this build does not know. */
function checkEngineBlocks(rel: string, text: string): SortableFinding[] {
  try {
    applyEngineFilter(text, EXTENSION_ENGINE_BLOCK_PROBE_ENGINE);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return [{ kind: 'engine-block-error', message: EXTENSION_PACKAGE_MESSAGES.engineBlockError(rel, message), sortKey: rel }];
  }
  return findEngineBlockIds(text)
    .filter(id => !isKnownEngineId(id))
    .map(id => ({ kind: 'unknown-engine-id', message: EXTENSION_PACKAGE_MESSAGES.unknownEngineId(rel, id), sortKey: `${rel}\u0000${id}` }));
}

function pathPattern(name: string): RegExp {
  const escapedName = name.split('/').map(escapeRegExp).join(SEPARATOR);
  return new RegExp(
    String.raw`(?:\.unikit|\{\{unikit_project_dir\}\})${SEPARATOR}extensions${SEPARATOR}${escapedName}${SEPARATOR}(${PATH_CHARS})`,
    'g',
  );
}

/**
 * The checked form of a referenced path, or null when it is not a path of a file: the anchor or query of
 * a link is cut, a shell or script variable (`$NAME`, `%NAME%`) makes it a template, `./` and `..` are
 * resolved, and a path that leaves the extension folder is not this check's business.
 */
function normalizeReferenced(raw: string): string | null {
  let value = raw.replaceAll('\\', '/').replace(EXTENSION_PATH_SUFFIX_RE, '');
  if (EXTENSION_PATH_VARIABLE_CHARS.some(char => value.includes(char))) return null;
  value = value.replace(TRAILING_PUNCTUATION, '');
  if (value.length === 0) return null;
  const folder = value.endsWith('/');
  const normalized = path.posix.normalize(value);
  if (normalized === '.' || normalized === './' || normalized === '..' || normalized.startsWith('../')) return null;
  return folder && !normalized.endsWith('/') ? `${normalized}/` : normalized;
}

function isInstalled(referenced: string, copied: readonly string[]): boolean {
  if (referenced.endsWith('/')) return copied.some(file => file.startsWith(referenced));
  if (copied.includes(referenced) || copied.some(file => file.startsWith(`${referenced}/`))) return true;
  // A path with a space is cut at the space: where it ends cannot be told, so it is not reported.
  return copied.some(file => file.startsWith(`${referenced} `));
}

/** Step 3: literal paths into the extension's own folder that the copy does not hold (DEC-026). */
function referencedPaths(text: string, name: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(pathPattern(name))) {
    const next = text.charAt((match.index ?? 0) + match[0].length);
    if ((EXTENSION_PATH_TEMPLATE_CHARS as readonly string[]).includes(next)) continue;
    const referenced = normalizeReferenced(match[1]);
    if (referenced !== null) found.push(referenced);
  }
  return found;
}

function isScannedForPaths(rel: string): boolean {
  const lower = rel.toLowerCase();
  return EXTENSION_PATH_SCAN_EXTENSIONS.some(extension => lower.endsWith(extension));
}

/**
 * Every finding of the copy at `extensionDir`. `manifest` is the full manifest of the accepted version
 * (not narrowed by a selection); `copied` is the list `collectExtensionPackage` returned.
 */
export async function runAcceptanceChecks(
  extensionDir: string,
  manifest: ExtensionManifest,
  copied: readonly string[],
): Promise<AcceptanceFinding[]> {
  const skillPaths = skillPathsOf(manifest);
  const findings: SortableFinding[] = await checkEngineDirs(extensionDir, skillPaths);
  const scanned = new Set<string>();

  for (const rel of await engineBlockTexts(extensionDir, manifest, skillPaths)) {
    const text = await readTextFile(path.join(extensionDir, ...rel.split('/')));
    if (text === null) continue; // not in the copy: the install itself reports a missing file
    scanned.add(rel);
    findings.push(...checkEngineBlocks(rel, text));
  }

  const reported = new Set<string>();
  for (const rel of copied) {
    if (!isScannedForPaths(rel)) continue;
    const text = await readTextFile(path.join(extensionDir, ...rel.split('/')));
    if (text === null) continue;
    scanned.add(rel);
    for (const referenced of referencedPaths(text, manifest.name)) {
      if (reported.has(referenced) || isInstalled(referenced, copied)) continue;
      reported.add(referenced);
      findings.push({ kind: 'path-not-installed', message: EXTENSION_PACKAGE_MESSAGES.pathNotInstalled(referenced), sortKey: referenced });
    }
  }

  findings.sort((a, b) => (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) || codeUnitCompare(a.sortKey, b.sortKey));
  logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.checksSummary(manifest.name, findings.length, scanned.size));
  return findings.map(({ kind, message }) => ({ kind, message }));
}
