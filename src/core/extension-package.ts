// What goes into `.unikit/extensions/<name>/` (DEC-025, REQ-020, REQ-021, ADR-0003): the rule of the
// source decides the base list, and `files` of the manifest, when present, narrows it.
//   clone of a git / GitHub source → every file of the clone except `.git`;
//   local folder inside a git repository → `git ls-files --cached --others --exclude-standard`
//     (tracked plus new not-ignored files, `.gitignore` applies), except `.git`;
//   local folder without git, or no `git` on PATH → every file except `.git`, plus a hint about `files`.
// The rule of the source applies even with `files`, so a local repository folder and its clone give
// the same copy, and a file git ignores never travels — not even inside a folder `files` names.
// `.git` is never copied; nothing outside the extension root is listed (paths come from walking the
// root or from git run with the root as its working directory).

import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { execFileSync } from 'child_process';
import { copyFile, listFilesRecursive } from '../utils/fs.js';
import { logInfo } from '../utils/log.js';
import { collectPointInjectionFiles, isPointInjection } from './extension-injections-schema.js';
import type { ExtensionManifest, ResolvedExtension } from './extensions.js';
import {
  EXTENSION_PACKAGE_LOG_COMPONENT,
  EXTENSION_PACKAGE_MESSAGES,
  GIT_DIR_NAME,
  GIT_LS_FILES_MAX_BUFFER,
  GIT_LS_FILES_SEPARATOR,
} from './constants-extension-package.js';

export type PackageBaseRule = 'clone' | 'git-ls-files' | 'all-but-git';

export interface ExtensionPackage {
  /** Posix paths relative to the extension root, sorted by code units, unique. */
  files: string[];
  baseRule: PackageBaseRule;
  /** The manifest has `files`. */
  narrowedByFiles: boolean;
}

/** A `files` entry matches nothing: the acceptance is refused before anything is written. */
export class ExtensionPackageError extends Error {}

const MANIFEST_FILE = 'extension.json';
const GIT_LS_FILES_ARGS = ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'];
const TRAILING_SLASHES = /\/+$/;

function toPosix(rel: string): string {
  return rel.split(path.sep).join('/');
}

function normalizeNamed(value: string): string {
  return path.posix.normalize(value.replaceAll('\\', '/')).replace(TRAILING_SLASHES, '');
}

function hasGitSegment(rel: string): boolean {
  return rel.split('/').includes(GIT_DIR_NAME);
}

function codeUnitSort(values: string[]): string[] {
  return values.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Every file under `dir`, relative to `root`, without `.git` segments. */
async function filesUnder(root: string, dir: string): Promise<string[]> {
  return (await listFilesRecursive(dir))
    .map(abs => toPosix(path.relative(root, abs)))
    .filter(rel => !hasGitSegment(rel));
}

/**
 * Every path the FULL manifest names (not the one narrowed by a selection: switched-off items stay in
 * the copy, `extension select` needs them): `skills[]`, the keys of `replaces`, `subagents[]`, the
 * `file` of every injection and the `references[]` of point injections, the `template` of every MCP
 * server and the `module` of every command. Normalised, without a trailing `/`, without repeats.
 */
export function manifestNamedPaths(manifest: ExtensionManifest): string[] {
  const injections = manifest.injections ?? [];
  const named = [
    ...(manifest.skills ?? []),
    ...Object.keys(manifest.replaces ?? {}),
    ...(manifest.subagents ?? []),
    ...collectPointInjectionFiles(injections),
    ...injections.filter(injection => !isPointInjection(injection)).map(injection => injection.file),
    ...(manifest.mcpServers ?? []).map(server => server.template),
    ...(manifest.commands ?? []).map(command => command.module),
  ];
  const unique: string[] = [];
  for (const value of named) {
    const normalized = normalizeNamed(value);
    if (!unique.includes(normalized)) unique.push(normalized);
  }
  return unique;
}

type GitListing = { ok: true; files: string[] } | { ok: false; reason: string };

function firstLine(text: string): string {
  return text.split('\n').map(line => line.trim()).find(line => line.length > 0) ?? '';
}

function gitFailureReason(error: unknown): string {
  const failure = error as { code?: string; stderr?: Buffer | string; message?: string };
  const stderr = failure.stderr ? firstLine(failure.stderr.toString()) : '';
  return stderr || failure.code || firstLine(failure.message ?? String(error));
}

/** `git ls-files` over the extension root: tracked plus new not-ignored files, folders expanded. */
async function listByGit(root: string): Promise<GitListing> {
  let output: Buffer;
  try {
    output = execFileSync('git', GIT_LS_FILES_ARGS, {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_LS_FILES_MAX_BUFFER,
      encoding: 'buffer',
    });
  } catch (error) {
    return { ok: false, reason: gitFailureReason(error) };
  }

  const files: string[] = [];
  for (const entry of output.toString('utf-8').split(GIT_LS_FILES_SEPARATOR)) {
    if (entry.length === 0) continue;
    const rel = entry.replace(TRAILING_SLASHES, '');
    if (hasGitSegment(rel)) continue;
    const abs = path.join(root, ...rel.split('/'));
    let stats: fs.Stats;
    try {
      stats = await fs.stat(abs);
    } catch {
      continue; // listed in the index, gone from the disk
    }
    if (stats.isDirectory()) {
      // A nested repository or a submodule: its files, without its `.git`.
      files.push(...await filesUnder(root, abs));
    } else if (stats.isFile()) {
      files.push(rel);
    }
  }
  return { ok: true, files };
}

/** The base list and its rule, before `files` narrows it. */
async function baseListing(resolved: ResolvedExtension): Promise<{ files: string[]; rule: PackageBaseRule }> {
  const root = resolved.localPath;
  const name = resolved.manifest.name;
  if (resolved.source.type === 'git' || resolved.source.type === 'github') {
    return { files: await filesUnder(root, root), rule: 'clone' };
  }

  const listing = await listByGit(root);
  if (!listing.ok) {
    logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.gitUnavailable(name, listing.reason));
    return { files: await filesUnder(root, root), rule: 'all-but-git' };
  }
  // The folder sits in a repository that ignores it: git's list does not describe this extension.
  if (!listing.files.includes(MANIFEST_FILE)) {
    logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.gitManifestNotListed(name));
    return { files: await filesUnder(root, root), rule: 'all-but-git' };
  }
  return { files: listing.files, rule: 'git-ls-files' };
}

function covers(candidate: string, allowed: string): boolean {
  return candidate === allowed || candidate.startsWith(`${allowed}/`);
}

export async function collectExtensionPackage(resolved: ResolvedExtension): Promise<ExtensionPackage> {
  const { manifest } = resolved;
  const base = await baseListing(resolved);
  let candidates = [...base.files];
  if (!candidates.includes(MANIFEST_FILE)) candidates.push(MANIFEST_FILE);

  const narrowedByFiles = manifest.files !== undefined;
  if (manifest.files !== undefined) {
    const allowed = [MANIFEST_FILE, ...manifestNamedPaths(manifest), ...manifest.files];
    for (const entry of manifest.files) {
      if (!candidates.some(candidate => covers(candidate, entry))) {
        throw new ExtensionPackageError(EXTENSION_PACKAGE_MESSAGES.filesNoMatch(entry));
      }
    }
    candidates = candidates.filter(candidate => allowed.some(entry => covers(candidate, entry)));
  } else if (base.rule === 'all-but-git') {
    console.log(chalk.dim(EXTENSION_PACKAGE_MESSAGES.noGitHint(manifest.name)));
  }

  const files = codeUnitSort([...new Set(candidates)]);
  logInfo(
    EXTENSION_PACKAGE_LOG_COMPONENT,
    EXTENSION_PACKAGE_MESSAGES.packageSummary(manifest.name, files.length, base.rule, narrowedByFiles),
  );
  return { files, baseRule: base.rule, narrowedByFiles };
}

export async function copyExtensionPackage(pkg: ExtensionPackage, sourceDir: string, targetDir: string): Promise<void> {
  for (const rel of pkg.files) {
    const parts = rel.split('/');
    await copyFile(path.join(sourceDir, ...parts), path.join(targetDir, ...parts));
  }
}
