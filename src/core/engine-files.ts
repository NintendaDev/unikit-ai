import path from 'path';
import { listDirectories, listFilesRecursive } from '../utils/fs.js';
import { getEngineParent, isKnownEngineId } from './engines.js';
import {
  ENGINES_DIR_NAME,
  ENGINE_FILES_LOG_COMPONENT,
  ENGINE_FILES_MESSAGES,
  ENGINE_NONE_LABEL,
} from './constants-engine-files.js';
import { SKILL_FILE } from './constants.js';
import { logInfo, logWarn } from '../utils/log.js';

// Engine files of a skill (ADR-0001): a skill source may carry `engines/<engine id>/`; a path P inside
// that folder lays over the root of the installed skill (`engines/unity/references/capture.md` →
// `references/capture.md`). For every path the installed file is chosen as
//   engines/<engine>/P → engines/<parent of engine>/P → neutral P → no file,
// path by path (DEC-002). This module only DECIDES; the installer (`installer/skill-tree.ts`) copies,
// and the acceptance of an extension takes the lists for its warnings from the same plan.

export type PlannedFileOrigin = 'neutral' | 'engine' | 'parent' | 'base-engine' | 'base-parent';

export interface PlannedSkillFile {
  /** Path relative to the installed skill root, posix separators. */
  rel: string;
  /** Absolute source path to copy from. */
  source: string;
  origin: PlannedFileOrigin;
}

export interface EngineOverlayPlan {
  /** Sorted by `rel` (code-unit order). */
  files: PlannedSkillFile[];
  /** Paths other engines have and this engine, its parent and the neutral part have not (REQ-004). Sorted. */
  missing: string[];
  /** Names under `engines/` that are not known engine ids, sorted; their files are not planned. */
  unknownEngineDirs: string[];
  /** `engines/<id>/SKILL.md` files that exist under known ids, sorted; never planned (REQ-003). */
  forbiddenSkillMd: string[];
  /** The skill has at least one known `engines/<id>/` directory. */
  declaresEngineFiles: boolean;
}

interface EngineDirs {
  /** Relative posix path → absolute source, per known engine id. */
  filesOf: Map<string, Map<string, string>>;
  unknown: string[];
  forbidden: string[];
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function codeUnitSort(values: string[]): string[] {
  return values.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

async function relativeFiles(dir: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  for (const abs of await listFilesRecursive(dir)) {
    files.set(toPosix(path.relative(dir, abs)), abs);
  }
  return files;
}

async function readEngineDirs(skillDir: string): Promise<EngineDirs> {
  const enginesDir = path.join(skillDir, ENGINES_DIR_NAME);
  const filesOf = new Map<string, Map<string, string>>();
  const unknown: string[] = [];
  const forbidden: string[] = [];
  for (const name of await listDirectories(enginesDir)) {
    if (!isKnownEngineId(name)) {
      unknown.push(name);
      continue;
    }
    const files = await relativeFiles(path.join(enginesDir, name));
    if (files.delete(SKILL_FILE)) {
      forbidden.push(`${ENGINES_DIR_NAME}/${name}/${SKILL_FILE}`);
    }
    filesOf.set(name, files);
  }
  return { filesOf, unknown: codeUnitSort(unknown), forbidden: codeUnitSort(forbidden) };
}

/**
 * Decide, for every path of the installed skill, which source file lands there.
 *
 * `fallbackDir` (replacements of a base skill only, DEC-005): the engine files of the base skill fill
 * the paths the replacement did not bring itself (`base-engine` / `base-parent`); the neutral files of
 * the base are never taken, and a path the base lacks for this engine is skipped silently (gaps of the
 * base are a test failure, EF-3, not a user warning).
 */
export async function planEngineOverlay(
  sourceDir: string,
  engineId: string | undefined,
  options: { fallbackDir?: string } = {},
): Promise<EngineOverlayPlan> {
  const neutral = new Map<string, string>();
  for (const [rel, abs] of await relativeFiles(sourceDir)) {
    if (rel === SKILL_FILE || rel.startsWith(`${ENGINES_DIR_NAME}/`)) continue;
    neutral.set(rel, abs);
  }

  const own = await readEngineDirs(sourceDir);
  const parent = engineId === undefined ? null : getEngineParent(engineId);
  const ownFiles = engineId === undefined ? undefined : own.filesOf.get(engineId);
  const parentFiles = parent === null ? undefined : own.filesOf.get(parent);

  const allPaths = new Set<string>(neutral.keys());
  for (const files of own.filesOf.values()) {
    for (const rel of files.keys()) allPaths.add(rel);
  }

  const files: PlannedSkillFile[] = [];
  const missing: string[] = [];
  for (const rel of allPaths) {
    if (engineId !== undefined && ownFiles?.has(rel)) {
      files.push({ rel, source: ownFiles.get(rel)!, origin: 'engine' });
    } else if (engineId !== undefined && parentFiles?.has(rel)) {
      files.push({ rel, source: parentFiles.get(rel)!, origin: 'parent' });
    } else if (neutral.has(rel)) {
      files.push({ rel, source: neutral.get(rel)!, origin: 'neutral' });
    } else if (engineId !== undefined) {
      missing.push(rel);
    }
  }

  if (options.fallbackDir && engineId !== undefined) {
    const base = await readEngineDirs(options.fallbackDir);
    const baseOwn = base.filesOf.get(engineId);
    const baseParent = parent === null ? undefined : base.filesOf.get(parent);
    const basePaths = new Set<string>();
    for (const baseFiles of base.filesOf.values()) {
      for (const rel of baseFiles.keys()) basePaths.add(rel);
    }
    for (const rel of basePaths) {
      if (allPaths.has(rel)) continue;
      if (baseOwn?.has(rel)) {
        files.push({ rel, source: baseOwn.get(rel)!, origin: 'base-engine' });
      } else if (baseParent?.has(rel)) {
        files.push({ rel, source: baseParent.get(rel)!, origin: 'base-parent' });
      }
    }
  }

  files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  codeUnitSort(missing);

  const count = (origins: PlannedFileOrigin[]) => files.filter(file => origins.includes(file.origin)).length;
  logInfo(
    ENGINE_FILES_LOG_COMPONENT,
    ENGINE_FILES_MESSAGES.plan(
      path.basename(sourceDir),
      engineId ?? ENGINE_NONE_LABEL,
      files.length,
      count(['engine']),
      count(['parent']),
      count(['base-engine', 'base-parent']),
      missing.length,
    ),
  );

  return {
    files,
    missing,
    unknownEngineDirs: own.unknown,
    forbiddenSkillMd: own.forbidden,
    declaresEngineFiles: own.filesOf.size > 0,
  };
}

const warnedSkills = new Set<string>();

/** One WARN line per skill per process (REQ-004) — not per agent. Nothing when `missing` is empty. */
export function warnMissingEngineFiles(skillName: string, engineId: string, missing: string[]): void {
  if (missing.length === 0 || warnedSkills.has(skillName)) return;
  warnedSkills.add(skillName);
  logWarn(ENGINE_FILES_LOG_COMPONENT, ENGINE_FILES_MESSAGES.missing(skillName, missing, engineId));
}
