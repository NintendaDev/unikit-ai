import fs from 'fs-extra';
import path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { logInfo } from './log.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Dev/test-only override for the packaged MCP catalog directory. Behaviour tests of the
 * installer point this at a fixture so they never read — or edit — the shipped configs;
 * the STRUCTURE of the shipped catalog stays the object of Part 5 / 5b / 7e3, which read
 * `mcp/` directly. Same shape as UNIKIT_OFFICIAL_REGISTRY_URL, and unrelated to it.
 *
 * It lives HERE and not in `core/constants.ts` because `utils/` is the leaf layer and must
 * not import upward (ARCHITECTURE.md, Dependency Rules). The no-hardcode rule is satisfied
 * by a named constant in either home; the layer rule is satisfied only by this one.
 *
 * Read in exactly one place ({@link getMcpDir}) — one point of read, one point of failure,
 * the same rule the notes path is held to.
 */
export const MCP_DIR_ENV_VAR = 'UNIKIT_MCP_DIR';

/**
 * Dev/test-only override for the packaged engine-bridge catalog (`engine-bridges/`), the
 * mirror of {@link MCP_DIR_ENV_VAR}: that one stays with the universal servers, this one
 * with the bridges. Same layer rule, same single point of read ({@link getBridgesDir}).
 */
export const BRIDGES_DIR_ENV_VAR = 'UNIKIT_BRIDGES_DIR';

const BRIDGES_PACKAGE_DIR = 'engine-bridges';

function getPackageRoot(): string {
  return path.resolve(__dirname, '..', '..');
}

export function getSkillsDir(): string {
  return path.join(getPackageRoot(), 'skills');
}

export function getSubagentsDir(): string {
  return path.join(getPackageRoot(), 'subagents');
}

export function getBundledRegistryDir(): string {
  return path.join(getPackageRoot(), 'rules-registry');
}

export function getMcpDir(): string {
  const override = process.env[MCP_DIR_ENV_VAR];
  if (override) {
    logInfo('getMcpDir', `MCP catalog overridden via ${MCP_DIR_ENV_VAR}=${override}`);
    return override;
  }
  return path.join(getPackageRoot(), 'mcp');
}

/** Root of the engine-bridge catalog; the dev/test seam is `UNIKIT_BRIDGES_DIR` (see `getMcpDir`). */
export function getBridgesDir(): string {
  const override = process.env[BRIDGES_DIR_ENV_VAR];
  if (override) {
    logInfo('getBridgesDir', `Engine bridge catalog overridden via ${BRIDGES_DIR_ENV_VAR}=${override}`);
    return override;
  }
  return path.join(getPackageRoot(), BRIDGES_PACKAGE_DIR);
}

export function getDataDir(): string {
  return path.join(getPackageRoot(), 'data');
}

export async function copyDirectory(src: string, dest: string): Promise<void> {
  await fs.ensureDir(dest);
  await fs.copy(src, dest, { overwrite: true });
}

/** Copy one file byte-for-byte, creating parent directories; overwrites. */
export async function copyFile(src: string, dest: string): Promise<void> {
  await fs.ensureDir(path.dirname(dest));
  await fs.copy(src, dest, { overwrite: true });
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** True for an existing regular file; a directory of the same name is not one. */
export async function isFile(filePath: string): Promise<boolean> {
  try {
    return (await fs.stat(filePath)).isFile();
  } catch {
    return false;
  }
}

export async function readJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    const content = await fs.readFile(filePath, 'utf-8');
    return JSON.parse(content) as T;
  } catch {
    return null;
  }
}

export async function writeJsonFile(filePath: string, data: unknown): Promise<void> {
  await fs.ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, JSON.stringify(data, null, 2) + '\n', 'utf-8');
}

export async function readTextFile(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf-8');
  } catch {
    return null;
  }
}

export async function readFileBuffer(filePath: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(filePath);
  } catch {
    return null;
  }
}

export async function listDirectories(dirPath: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name);
  } catch {
    return [];
  }
}

// Sorted, not raw readdir order: callers turn this list into user-visible order
// (the MCP wizard pre-selects the first entry) and into concatenated content
// (bridge rules trees, gamedesign system assets). readdir order is filesystem
// dependent, so without the sort the same repo produces different output on
// different machines.
export async function listFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    return entries
      .filter(entry => entry.isFile())
      .map(entry => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * Every entry of a directory — files, directories and symbolic links alike — sorted; an absent
 * directory has none. Unlike `listDirectories` / `listFiles` this does not look at the entry type,
 * which is what an "is this directory empty" check needs: a symlink to someone else's skill is
 * neither a file nor a directory to `Dirent`.
 */
export async function listEntries(dirPath: string): Promise<string[]> {
  try {
    return (await fs.readdir(dirPath)).sort();
  } catch {
    return [];
  }
}

export async function writeTextFile(filePath: string, content: string): Promise<void> {
  await fs.ensureDir(path.dirname(filePath));
  await fs.writeFile(filePath, content, 'utf-8');
}

export async function listFilesRecursive(dirPath: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(currentDir: string): Promise<void> {
    const entries = await fs.readdir(currentDir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        files.push(fullPath);
      }
    }
  }

  try {
    const stats = await fs.stat(dirPath);
    if (!stats.isDirectory()) {
      return [];
    }
  } catch {
    return [];
  }

  await walk(dirPath);
  files.sort((a, b) => a.localeCompare(b));
  return files;
}

export async function hashFile(filePath: string): Promise<string | null> {
  const content = await readFileBuffer(filePath);
  if (!content) return null;
  return createHash('sha256').update(content).digest('hex');
}

export async function hashDirectory(dirPath: string): Promise<string | null> {
  const files = await listFilesRecursive(dirPath);
  if (files.length === 0) {
    return null;
  }

  const hasher = createHash('sha256');
  for (const absFile of files) {
    const content = await readFileBuffer(absFile);
    if (!content) {
      return null;
    }
    const relPath = path.relative(dirPath, absFile).replaceAll('\\', '/');
    hasher.update(`path:${relPath}\n`);
    hasher.update(content);
    hasher.update('\n');
  }

  return hasher.digest('hex');
}

export async function ensureDir(dirPath: string): Promise<void> {
  await fs.ensureDir(dirPath);
}

export async function removeDirectory(dirPath: string): Promise<void> {
  await fs.remove(dirPath);
}

export async function removeFile(filePath: string): Promise<void> {
  await fs.remove(filePath);
}

/**
 * Move a file or directory subtree from `src` to `dest`, creating the
 * destination's parent directory first. `overwrite: false` keeps the move
 * non-destructive — callers guard against an existing `dest` before calling.
 */
export async function movePath(src: string, dest: string): Promise<void> {
  await fs.ensureDir(path.dirname(dest));
  await fs.move(src, dest, { overwrite: false });
}
