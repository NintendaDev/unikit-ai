import path from 'path';
import { execSync } from 'child_process';
import semver from 'semver';
import {
  readJsonFile, fileExists,
  ensureDir, removeDirectory, listDirectories,
} from '../utils/fs.js';
import type { ExtensionRecord } from './config.js';
import { parseInjections, type ExtensionInjection } from './extension-injections-schema.js';
import { renameManifestSkillNames } from './skill-renames.js';
import { skillDirNameError } from './skill-dir-name.js';
import { SKILL_DIR_NAME_MESSAGES } from './constants-skill-dir.js';
import {
  deriveReplacedSkills, listExtensionItems, normalizeToItems, type ExtensionSelection,
} from './extension-selection.js';
import { parseManifestFields, type ExtensionSetting } from './extension-manifest-fields.js';
import { collectExtensionPackage, copyExtensionPackage, type ExtensionPackage } from './extension-package.js';
import { validateExtensionName } from './extension-name.js';
import { EXTENSION_MANIFEST_FILE } from './constants-extension-package.js';

export type { ExtensionInjection, PositionInjection, PointInjection } from './extension-injections-schema.js';
export type { ExtensionSetting, ExtensionSettingType } from './extension-manifest-fields.js';
export { validateExtensionName, validateNewExtensionName } from './extension-name.js';

// --- Constants ---

const MANIFEST_FILENAME = EXTENSION_MANIFEST_FILE;
const EXTENSIONS_DIR = '.unikit/extensions';

// --- Types ---

export interface ExtensionMcpServer {
  key: string;
  template: string;
}

export interface ExtensionCommand {
  name: string;
  description: string;
  module: string;
}

export interface ExtensionManifest {
  name: string;
  version: string;
  description?: string;
  commands?: ExtensionCommand[];
  skills?: string[];
  subagents?: string[];
  replaces?: Record<string, string>;
  injections?: ExtensionInjection[];
  mcpServers?: ExtensionMcpServer[];
  /** What the extension needs at run time beyond what the manifest names (DEC-025): paths, normalised. */
  files?: string[];
  /** Keys of `extensions.<name>.` in `config.yaml` (DEC-017). */
  settings?: ExtensionSetting[];
}

export type ExtensionSourceType = 'local' | 'git' | 'github';

export interface ExtensionSource {
  type: ExtensionSourceType;
  raw: string;
  resolved: string;
}

export interface ResolvedExtension {
  manifest: ExtensionManifest;
  source: ExtensionSource;
  localPath: string;
}

// --- Source classification ---

export function classifySource(raw: string): ExtensionSource {
  const normalized = raw.replaceAll('\\', '/');

  // Local path: starts with ./ ../ / or drive letter (C:)
  if (/^(\.\/|\.\.|\/|[a-zA-Z]:)/.test(normalized)) {
    return { type: 'local', raw, resolved: path.resolve(raw) };
  }

  // Git URL: starts with git://, https://*.git, or ssh://
  if (/^(git:\/\/|https?:\/\/.*\.git|ssh:\/\/)/.test(normalized) || normalized.endsWith('.git')) {
    return { type: 'git', raw, resolved: normalized };
  }

  // GitHub shorthand: owner/repo or owner/repo#ref
  if (/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+(#.+)?$/.test(normalized)) {
    const [repo, ref] = normalized.split('#');

    return {
      type: 'github',
      raw,
      resolved: ref ? `https://github.com/${repo}.git#${ref}` : `https://github.com/${repo}.git`,
    };
  }

  // Fallback: treat as local path
  return { type: 'local', raw, resolved: path.resolve(raw) };
}

// --- Validation ---

export function validateManifest(manifest: unknown): { valid: true; manifest: ExtensionManifest } | { valid: false; error: string } {
  if (!manifest || typeof manifest !== 'object') {
    return { valid: false, error: 'Manifest must be a JSON object' };
  }

  const m = manifest as Record<string, unknown>;

  if (typeof m.name !== 'string' || !m.name) {
    return { valid: false, error: 'Manifest must have a string "name" field' };
  }

  const nameError = validateExtensionName(m.name as string);
  if (nameError) {
    return { valid: false, error: nameError };
  }

  if (typeof m.version !== 'string' || !semver.valid(m.version as string)) {
    return { valid: false, error: `Manifest "version" must be a valid semver string, got: ${m.version}` };
  }

  // Validate skills array; the last segment of a path is the installed folder name
  if (m.skills !== undefined) {
    if (!Array.isArray(m.skills) || !m.skills.every((s: unknown) => typeof s === 'string')) {
      return { valid: false, error: '"skills" must be an array of strings' };
    }
    for (const entry of m.skills as string[]) {
      const nameError = skillDirNameError(path.basename(entry));
      if (nameError) return { valid: false, error: SKILL_DIR_NAME_MESSAGES.manifestSkill(entry, nameError) };
    }
  }

  // Validate subagents array
  if (m.subagents !== undefined) {
    if (!Array.isArray(m.subagents) || !m.subagents.every((s: unknown) => typeof s === 'string')) {
      return { valid: false, error: '"subagents" must be an array of strings' };
    }
  }

  // Validate replaces
  if (m.replaces !== undefined) {
    if (typeof m.replaces !== 'object' || m.replaces === null || Array.isArray(m.replaces)) {
      return { valid: false, error: '"replaces" must be an object mapping skill paths to base skill names' };
    }
    for (const [key, value] of Object.entries(m.replaces as Record<string, unknown>)) {
      if (typeof value !== 'string') {
        return { valid: false, error: `"replaces.${key}" must be a string (base skill name)` };
      }
      const nameError = skillDirNameError(value);
      if (nameError) return { valid: false, error: SKILL_DIR_NAME_MESSAGES.manifestReplaces(key, nameError) };
    }
  }

  // Validate injections (both entry shapes: position and point)
  let injections: ExtensionInjection[] | undefined;
  if (m.injections !== undefined) {
    const parsed = parseInjections(m.injections);
    if (!parsed.ok) return { valid: false, error: parsed.error };
    injections = parsed.injections;
  }

  // Validate commands
  if (m.commands !== undefined) {
    if (!Array.isArray(m.commands)) {
      return { valid: false, error: '"commands" must be an array' };
    }
    for (let i = 0; i < m.commands.length; i++) {
      const cmd = m.commands[i] as Record<string, unknown>;
      if (!cmd || typeof cmd !== 'object') {
        return { valid: false, error: `commands[${i}] must be an object` };
      }
      if (typeof cmd.name !== 'string') {
        return { valid: false, error: `commands[${i}].name must be a string` };
      }
      if (typeof cmd.description !== 'string') {
        return { valid: false, error: `commands[${i}].description must be a string` };
      }
      if (typeof cmd.module !== 'string') {
        return { valid: false, error: `commands[${i}].module must be a string` };
      }
    }
  }

  // Validate mcpServers
  if (m.mcpServers !== undefined) {
    if (!Array.isArray(m.mcpServers)) {
      return { valid: false, error: '"mcpServers" must be an array' };
    }
    for (let i = 0; i < m.mcpServers.length; i++) {
      const srv = m.mcpServers[i] as Record<string, unknown>;
      if (!srv || typeof srv !== 'object') {
        return { valid: false, error: `mcpServers[${i}] must be an object` };
      }
      if (typeof srv.key !== 'string') {
        return { valid: false, error: `mcpServers[${i}].key must be a string` };
      }
      if (typeof srv.template !== 'string') {
        return { valid: false, error: `mcpServers[${i}].template must be a string` };
      }
    }
  }

  // Validate files and settings (extension-manifest-fields.ts)
  const fields = parseManifestFields(m);
  if (!fields.ok) return { valid: false, error: fields.error };

  // The renamed base skills an extension names (replaces, injection targets) are read under their new names.
  return {
    valid: true,
    manifest: renameManifestSkillNames({
      name: m.name as string,
      version: m.version as string,
      description: typeof m.description === 'string' ? m.description : undefined,
      commands: m.commands as ExtensionCommand[] | undefined,
      skills: m.skills as string[] | undefined,
      subagents: m.subagents as string[] | undefined,
      replaces: m.replaces as Record<string, string> | undefined,
      injections,
      mcpServers: m.mcpServers as ExtensionMcpServer[] | undefined,
      ...fields.value,
    }, m.name as string),
  };
}

// --- Resolve from sources ---

export async function resolveFromLocal(localPath: string): Promise<ResolvedExtension> {
  const absPath = path.resolve(localPath);
  const manifestPath = path.join(absPath, MANIFEST_FILENAME);

  if (!(await fileExists(manifestPath))) {
    throw new Error(`No ${MANIFEST_FILENAME} found at ${absPath}`);
  }

  const raw = await readJsonFile<unknown>(manifestPath);
  const result = validateManifest(raw);

  if (!result.valid) {
    throw new Error(`Invalid manifest at ${manifestPath}: ${result.error}`);
  }

  return {
    manifest: result.manifest,
    source: { type: 'local', raw: localPath, resolved: absPath },
    localPath: absPath,
  };
}

export async function resolveFromGit(gitUrl: string): Promise<ResolvedExtension> {
  const { tmpdir } = await import('os');
  const tmpDir = path.join(tmpdir(), `unikit-ext-${process.pid}-${Date.now()}`);

  try {
    const [url, ref] = gitUrl.split('#');

    const cloneArgs = ref
      ? `clone --depth 1 --branch ${ref} ${url} ${tmpDir}`
      : `clone --depth 1 ${url} ${tmpDir}`;

    execSync(`git ${cloneArgs}`, { stdio: 'pipe', timeout: 30000 });

    const manifestPath = path.join(tmpDir, MANIFEST_FILENAME);
    if (!(await fileExists(manifestPath))) {
      throw new Error(`No ${MANIFEST_FILENAME} found in cloned repository`);
    }

    const raw = await readJsonFile<unknown>(manifestPath);
    const result = validateManifest(raw);

    if (!result.valid) {
      throw new Error(`Invalid manifest in cloned repository: ${result.error}`);
    }

    return {
      manifest: result.manifest,
      source: { type: 'git', raw: gitUrl, resolved: gitUrl },
      localPath: tmpDir,
    };
  } catch (error) {
    await removeDirectory(tmpDir);
    throw error;
  }
}

export async function resolveExtension(sourceRaw: string): Promise<ResolvedExtension> {
  const source = classifySource(sourceRaw);

  switch (source.type) {
    case 'local':
      return resolveFromLocal(source.resolved);
    case 'git':
    case 'github':
      return resolveFromGit(source.resolved);
  }
}

// --- GitHub API version check ---

/** @public Lightweight version check for GitHub sources without full git clone */
export async function fetchGitHubManifest(
  owner: string,
  repo: string,
  ref?: string,
): Promise<ExtensionManifest | null> {
  const token = process.env['GITHUB_TOKEN'];
  const branch = ref ?? 'main';
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${MANIFEST_FILENAME}?ref=${branch}`;

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github.v3.raw',
    'User-Agent': 'unikit-ai',
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  try {
    const response = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(10000),
    });

    if (response.status === 403) {
      const remaining = response.headers.get('x-ratelimit-remaining');
      if (remaining === '0') {
        console.warn('GitHub API rate limit exceeded. Set GITHUB_TOKEN to increase limit.');
      }

      return null;
    }

    if (!response.ok) return null;

    const raw = await response.json();
    const result = validateManifest(raw);

    return result.valid ? result.manifest : null;
  } catch {
    return null;
  }
}

// --- Extension storage ---

export function getExtensionsDir(projectDir: string): string {
  return path.join(projectDir, EXTENSIONS_DIR);
}

export function getExtensionDir(projectDir: string, extensionName: string): string {
  return path.join(projectDir, EXTENSIONS_DIR, extensionName);
}

/**
 * Writes the extension's own files into `.unikit/extensions/<name>/` (ADR-0003); returns what was copied.
 * The package is collected BEFORE the previous copy goes, so a refused `files` entry leaves it as it was.
 */
export async function commitExtensionInstall(
  projectDir: string,
  resolved: ResolvedExtension,
  collected?: ExtensionPackage,
): Promise<ExtensionPackage> {
  const targetDir = getExtensionDir(projectDir, resolved.manifest.name);
  const pkg = collected ?? await collectExtensionPackage(resolved);

  // Remove previous version if exists
  await removeDirectory(targetDir);
  await ensureDir(targetDir);

  // Copy extension files
  await copyExtensionPackage(pkg, resolved.localPath, targetDir);

  // Clean up git clone temp dir
  if (resolved.source.type === 'git' || resolved.source.type === 'github') {
    await removeDirectory(resolved.localPath);
  }

  return pkg;
}

export async function removeExtensionFiles(
  projectDir: string,
  extensionName: string,
): Promise<void> {
  const targetDir = getExtensionDir(projectDir, extensionName);
  await removeDirectory(targetDir);
}

/** @public Used for config/disk integrity reconciliation */
export async function listInstalledExtensions(projectDir: string): Promise<string[]> {
  const extDir = getExtensionsDir(projectDir);
  if (!(await fileExists(extDir))) return [];

  return listDirectories(extDir);
}

export async function loadExtensionManifest(
  extensionDir: string,
): Promise<ExtensionManifest | null> {
  const manifestPath = path.join(extensionDir, MANIFEST_FILENAME);
  const raw = await readJsonFile<unknown>(manifestPath);
  if (!raw) return null;

  const result = validateManifest(raw);

  return result.valid ? result.manifest : null;
}

export async function loadAllExtensions(
  projectDir: string,
  registeredNames: string[],
): Promise<{ dir: string; manifest: ExtensionManifest }[]> {
  const results: { dir: string; manifest: ExtensionManifest }[] = [];

  for (const name of registeredNames) {
    const nameError = validateExtensionName(name);
    if (nameError) continue;

    const extDir = getExtensionDir(projectDir, name);
    const manifest = await loadExtensionManifest(extDir);
    if (manifest) {
      results.push({ dir: extDir, manifest });
    }
  }

  return results;
}

// --- Extension record helpers ---

/**
 * Builds the record stored in `.unikit.json`. `replacedSkills` counts only the replacements the
 * selection leaves on; `selection` (when given) is narrowed to the items this version offers.
 * Without a selection the record carries no `selection` field — the legacy form.
 */
export function buildExtensionRecord(
  resolved: ResolvedExtension,
  selection?: ExtensionSelection,
): ExtensionRecord {
  const record: ExtensionRecord = {
    name: resolved.manifest.name,
    source: resolved.source.raw,
    version: resolved.manifest.version,
    replacedSkills: deriveReplacedSkills(resolved.manifest, selection),
  };
  if (selection !== undefined) {
    record.selection = normalizeToItems(selection, listExtensionItems(resolved.manifest));
  }

  return record;
}

export function findExtensionRecord(
  extensions: ExtensionRecord[],
  name: string,
): ExtensionRecord | undefined {
  return extensions.find(ext => ext.name === name);
}

// --- Conflict detection ---

export function checkReplacementConflicts(
  existingExtensions: ExtensionRecord[],
  newManifest: ExtensionManifest,
): string[] {
  const conflicts: string[] = [];

  if (!newManifest.replaces) return conflicts;

  const existingReplacements = new Map<string, string>();
  for (const ext of existingExtensions) {
    if (ext.replacedSkills) {
      for (const baseName of Object.keys(ext.replacedSkills)) {
        existingReplacements.set(baseName, ext.name);
      }
    }
  }

  for (const baseName of Object.values(newManifest.replaces)) {
    const existingOwner = existingReplacements.get(baseName);
    if (existingOwner && existingOwner !== newManifest.name) {
      conflicts.push(`Skill "${baseName}" is already replaced by extension "${existingOwner}"`);
    }
  }

  return conflicts;
}
