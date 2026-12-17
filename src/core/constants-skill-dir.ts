// Texts of the guard on the name of an installed skill folder (`skill-dir-name.ts`). Split out of
// `constants.ts`, which sits at the Part 7i ceiling. NOT re-exported from `constants.ts`; consumers
// import `./constants-skill-dir.js` directly. A leaf of the import graph.

export const SKILL_DIR_NAME_LOG_COMPONENT = 'installer';

export const SKILL_DIR_NAME_MESSAGES = {
  notOneFolder: (name: string) =>
    `skill name ${JSON.stringify(name)} is not one folder name — refused before anything is written or removed`,
  manifestSkill: (entry: string, reason: string) => `"skills" entry ${JSON.stringify(entry)}: ${reason}`,
  manifestReplaces: (key: string, reason: string) => `"replaces.${key}": ${reason}`,
} as const;
