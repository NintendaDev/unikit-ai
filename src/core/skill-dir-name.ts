// The name of an installed skill folder (`<skillsDir>/<name>`) must be one folder name.
//
// Every skill install empties that folder first (DEC-009) and a removal deletes it whole, so a name
// that is empty, `.`, `..` or carries a path separator points the delete at the skills folder or at
// the agent's config folder itself. Package skill names are always safe; the names of an extension
// come from its manifest. `validateManifest` refuses such a manifest, and the installer checks the
// name again right before it touches the disk (a config can still carry one). A leaf of the import graph.

import { SKILL_DIR_NAME_MESSAGES } from './constants-skill-dir.js';

const PATH_SEPARATOR_PATTERN = /[\\/]/;
const NUL_CHAR = '\0';
const RELATIVE_SEGMENTS: ReadonlySet<string> = new Set(['.', '..']);

/** `null` when `name` is one folder name; otherwise the reason it is refused. */
export function skillDirNameError(name: string): string | null {
  const notOneFolder = name.length === 0
    || RELATIVE_SEGMENTS.has(name)
    || PATH_SEPARATOR_PATTERN.test(name)
    || name.includes(NUL_CHAR);
  return notOneFolder ? SKILL_DIR_NAME_MESSAGES.notOneFolder(name) : null;
}
