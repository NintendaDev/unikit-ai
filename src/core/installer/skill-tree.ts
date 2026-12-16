// The one writer of an installed skill folder (ADR-0001, DEC-009). Base skills, extension skills and
// replacements all reach it through `installSkillWithTransformer`: it writes the folder from a clean
// state, lays the engine files of the project's engine over the skill root by `planEngineOverlay`, and
// passes every `.md` through the engine-block filter. The root SKILL.md is never written here — the
// caller writes it from the transformer output; `{{…}}` substitution and the Codex invocation rewrite
// run afterwards over the written tree, so they reach the engine files too.

import path from 'path';
import { copyFile, ensureDir, readTextFile, removeDirectory, writeTextFile } from '../../utils/fs.js';
import { planEngineOverlay, warnMissingEngineFiles } from '../engine-files.js';
import { applyEngineFilter } from '../engine-filter.js';
import { ENGINE_FILES_MESSAGES, ENGINE_NONE_LABEL } from '../constants-engine-files.js';
import { logInfo } from '../../utils/log.js';
import { isMarkdownFile } from './shared.js';

const INSTALLER_LOG_COMPONENT = 'installer';

export interface WriteSkillTreeOptions {
  /** Installed name (the base name for a replacement) — the key of the missing-file warning. */
  skillName: string;
  engineId?: string;
  /** Source folder of the base skill: replacements only (DEC-005). */
  fallbackDir?: string;
  /** Default true: remove `targetDir` first. */
  clean?: boolean;
  /** Default: every planned file. */
  filter?: (rel: string) => boolean;
}

export async function writeSkillTree(sourceDir: string, targetDir: string, options: WriteSkillTreeOptions): Promise<void> {
  const { skillName, engineId, fallbackDir, clean = true, filter } = options;

  // A clean folder on every install (DEC-009): files of the previous engine and stale files of an
  // earlier version go without any stored state. The trade-off is the one `removeSkillsByName`
  // already makes: an install that fails after this line leaves the skill absent or without its
  // SKILL.md (the caller writes it last), and the next run installs it again.
  if (clean) await removeDirectory(targetDir);
  await ensureDir(targetDir);

  const plan = await planEngineOverlay(sourceDir, engineId, { fallbackDir });
  if (engineId !== undefined && plan.missing.length > 0) {
    warnMissingEngineFiles(skillName, engineId, plan.missing);
  }

  let written = 0;
  for (const file of plan.files) {
    if (filter && !filter(file.rel)) continue;
    const dest = path.join(targetDir, ...file.rel.split('/'));
    if (isMarkdownFile(file.rel)) {
      const text = await readTextFile(file.source);
      // A planned file that cannot be read (gone or locked since the plan) stops the install: an
      // empty file in its place would be installed silently and pass for the real text.
      if (text === null) throw new Error(ENGINE_FILES_MESSAGES.unreadable(skillName, file.rel));
      await writeTextFile(dest, applyEngineFilter(text, engineId).content);
    } else {
      await copyFile(file.source, dest);
    }
    written++;
  }

  logInfo(INSTALLER_LOG_COMPONENT, ENGINE_FILES_MESSAGES.treeWritten(skillName, written, engineId ?? ENGINE_NONE_LABEL));
}
