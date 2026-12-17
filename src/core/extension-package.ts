// What goes into `.unikit/extensions/<name>/` (DEC-025, REQ-020, REQ-021, ADR-0003): the rule of the
// source decides the base list, and `files` of the manifest, when present, narrows it.
//   clone of a git / GitHub source → every file of the clone except `.git`;
//   local folder inside a git repository → `git ls-files --cached --others --exclude-standard`
//     (tracked plus new not-ignored files, `.gitignore` applies), except `.git`; a nested repository
//     or a submodule is listed by its own git the same way;
//   local folder without git, or no `git` on PATH → every file except `.git`, plus a hint about `files`.
// The rule of the source applies even with `files`, so a local repository folder and its clone give
// the same copy, and a file git ignores never travels — not even inside a folder `files` names.
// Links: one policy in every mode — a link whose real path stays inside the extension is followed (its
// content is copied), a link out of the extension is never followed and is named in one WARN line.
// `.git` is never copied, and every copied file's real path is inside the extension root. A path the
// manifest names that the rule dropped refuses the extension before anything is written.

import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { execFileSync } from 'child_process';
import { copyFile } from '../utils/fs.js';
import { logInfo, logWarn } from '../utils/log.js';
import { collectPointInjectionFiles, isPointInjection } from './extension-injections-schema.js';
import type { ExtensionManifest, ResolvedExtension } from './extensions.js';
import { SKILL_FILE } from './constants.js';
import {
  EXTENSION_MANIFEST_FILE,
  EXTENSION_PACKAGE_LOG_COMPONENT,
  EXTENSION_PACKAGE_MESSAGES,
  GIT_DIR_NAME,
  GIT_LOCATION_ENV_VARS,
  GIT_LS_FILES_CONFIG,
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

/** A `files` entry matches nothing, or a named path was dropped: the acceptance is refused before anything is written. */
export class ExtensionPackageError extends Error {}

const GIT_LS_FILES_ARGS = [...GIT_LS_FILES_CONFIG, 'ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '.'];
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

function isInside(realRoot: string, realPath: string): boolean {
  const rel = path.relative(realRoot, realPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function realPathOf(abs: string): Promise<string | null> {
  try {
    return await fs.realpath(abs);
  } catch {
    return null;
  }
}

/** The state of one listing: the real root and the links already reported. */
interface Listing {
  name: string;
  root: string;
  realRoot: string;
  reportedLinks: Set<string>;
}

function reportLinkOutside(listing: Listing, rel: string): void {
  if (listing.reportedLinks.has(rel)) return;
  listing.reportedLinks.add(rel);
  logWarn(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.linkOutside(listing.name, rel));
}

/** The shortest prefix of `rel` whose real path leaves the extension: the link to name in the WARN line. */
async function outsidePrefix(listing: Listing, rel: string): Promise<string> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const prefix = parts.slice(0, i).join('/');
    const real = await realPathOf(path.join(listing.root, ...prefix.split('/')));
    if (real !== null && !isInside(listing.realRoot, real)) return prefix;
  }
  return rel;
}

/**
 * Every file under `rel` (a folder), links inside the extension followed, links out of it reported.
 * `ancestors` are the real folders of the current descent: a link back into one of them is a cycle.
 */
async function walk(listing: Listing, rel: string, into: string[], ancestors: ReadonlySet<string> = new Set()): Promise<void> {
  const abs = rel === '' ? listing.root : path.join(listing.root, ...rel.split('/'));
  const real = await realPathOf(abs);
  if (real === null || ancestors.has(real)) return;
  const chain = new Set(ancestors).add(real);

  let entries: string[];
  try {
    entries = (await fs.readdir(abs)).sort();
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry === GIT_DIR_NAME) continue;
    const childRel = rel === '' ? entry : `${rel}/${entry}`;
    await addPath(listing, childRel, into, (child) => walk(listing, child, into, chain));
  }
}

/** One path of a listing: a file is added, a folder is handed to `onFolder`, a link out is reported. */
async function addPath(listing: Listing, rel: string, into: string[], onFolder: (rel: string) => Promise<void>): Promise<void> {
  if (hasGitSegment(rel)) return;
  const abs = path.join(listing.root, ...rel.split('/'));
  const real = await realPathOf(abs);
  if (real === null) return; // listed by git, gone from the disk, or a dangling link
  if (!isInside(listing.realRoot, real)) {
    reportLinkOutside(listing, await outsidePrefix(listing, rel));
    return;
  }
  const stats = await fs.stat(real);
  if (stats.isDirectory()) await onFolder(rel);
  else if (stats.isFile()) into.push(rel);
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

/** The caller's environment without the variables that would point git at another repository. */
function gitEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if ((GIT_LOCATION_ENV_VARS as readonly string[]).includes(key.toUpperCase())) delete env[key];
  }
  return env;
}

/** The raw `git ls-files` entries of a folder (relative to it), or why git did not answer. */
function gitEntries(dir: string): GitListing {
  try {
    const output = execFileSync('git', GIT_LS_FILES_ARGS, {
      cwd: dir,
      env: gitEnvironment(),
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: GIT_LS_FILES_MAX_BUFFER,
      encoding: 'buffer',
    });
    const files = output.toString('utf-8').split(GIT_LS_FILES_SEPARATOR)
      .filter(entry => entry.length > 0)
      .map(entry => entry.replace(TRAILING_SLASHES, ''));
    return { ok: true, files };
  } catch (error) {
    return { ok: false, reason: gitFailureReason(error) };
  }
}

/** `git ls-files` over a folder of the extension (`rel`, '' for the root), nested repositories by their own git. */
async function listByGit(listing: Listing, rel: string, into: string[]): Promise<GitListing> {
  const dir = rel === '' ? listing.root : path.join(listing.root, ...rel.split('/'));
  const entries = gitEntries(dir);
  if (!entries.ok) return entries;
  const prefix = rel === '' ? '' : `${rel}/`;
  for (const entry of entries.files) {
    await addPath(listing, prefix + entry, into, async (folder) => {
      // A nested repository or a submodule: what its own git lists; everything but .git when it does not answer.
      const nested: string[] = [];
      const own = await listByGit(listing, folder, nested);
      if (!own.ok) await walk(listing, folder, nested);
      logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.nestedRepository(listing.name, folder, nested.length));
      into.push(...nested);
    });
  }
  return { ok: true, files: into };
}

/**
 * Every path the FULL manifest names (not the one narrowed by a selection: switched-off items stay in
 * the copy, `extension select` needs them): `skills[]`, the keys of `replaces`, `subagents[]`, the
 * `file` of every injection and the `references[]` of point injections, the `template` of every MCP
 * server and the `module` of every command. Normalised, without a trailing `/`, without repeats.
 */
export function manifestNamedPaths(manifest: ExtensionManifest): string[] {
  const unique: string[] = [];
  for (const value of [...skillFolders(manifest), ...namedFiles(manifest)]) {
    if (!unique.includes(value)) unique.push(value);
  }
  return unique;
}

function skillFolders(manifest: ExtensionManifest): string[] {
  return [...(manifest.skills ?? []), ...Object.keys(manifest.replaces ?? {})].map(normalizeNamed);
}

function namedFiles(manifest: ExtensionManifest): string[] {
  const injections = manifest.injections ?? [];
  return [
    ...(manifest.subagents ?? []),
    ...collectPointInjectionFiles(injections),
    ...injections.filter(injection => !isPointInjection(injection)).map(injection => injection.file),
    ...(manifest.mcpServers ?? []).map(server => server.template),
    ...(manifest.commands ?? []).map(command => command.module),
  ].map(normalizeNamed);
}

/** The base list and its rule, before `files` narrows it. */
async function baseListing(resolved: ResolvedExtension, listing: Listing): Promise<{ files: string[]; rule: PackageBaseRule }> {
  const walkAll = async (): Promise<string[]> => {
    const files: string[] = [];
    await walk(listing, '', files);
    return files;
  };
  if (resolved.source.type === 'git' || resolved.source.type === 'github') {
    return { files: await walkAll(), rule: 'clone' };
  }

  const listed: string[] = [];
  const answer = await listByGit(listing, '', listed);
  if (!answer.ok) {
    logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.gitUnavailable(listing.name, answer.reason));
    return { files: await walkAll(), rule: 'all-but-git' };
  }
  // The folder sits in a repository that ignores it: git's list does not describe this extension.
  if (!listed.includes(EXTENSION_MANIFEST_FILE)) {
    logInfo(EXTENSION_PACKAGE_LOG_COMPONENT, EXTENSION_PACKAGE_MESSAGES.gitManifestNotListed(listing.name));
    return { files: await walkAll(), rule: 'all-but-git' };
  }
  return { files: listed, rule: 'git-ls-files' };
}

function covers(candidate: string, allowed: string): boolean {
  return candidate === allowed || candidate.startsWith(`${allowed}/`);
}

/** A path the manifest names that exists in the source but did not make it into the copy refuses the extension. */
async function assertNamedPathsCopied(listing: Listing, manifest: ExtensionManifest, files: readonly string[], rule: PackageBaseRule): Promise<void> {
  const required = [...skillFolders(manifest).map(folder => `${folder}/${SKILL_FILE}`), ...namedFiles(manifest)];
  for (const rel of required) {
    if (files.includes(rel) || rel.startsWith('..')) continue;
    const real = await realPathOf(path.join(listing.root, ...rel.split('/')));
    if (real === null) continue; // absent from the source too: the install reports it as before
    const spelled = toPosix(path.relative(listing.realRoot, real));
    let reason: string = EXTENSION_PACKAGE_MESSAGES.namedPathOutside;
    if (isInside(listing.realRoot, real) && spelled !== rel && spelled.toLowerCase() === rel.toLowerCase()) {
      reason = EXTENSION_PACKAGE_MESSAGES.namedPathSpelled(spelled);
    }
    else if (isInside(listing.realRoot, real) && rule === 'git-ls-files') reason = EXTENSION_PACKAGE_MESSAGES.namedPathIgnored;
    throw new ExtensionPackageError(EXTENSION_PACKAGE_MESSAGES.namedPathDropped(rel, reason));
  }
}

export async function collectExtensionPackage(resolved: ResolvedExtension): Promise<ExtensionPackage> {
  const { manifest } = resolved;
  const root = resolved.localPath;
  const listing: Listing = {
    name: manifest.name,
    root,
    realRoot: (await realPathOf(root)) ?? path.resolve(root),
    reportedLinks: new Set(),
  };
  const base = await baseListing(resolved, listing);
  let candidates = base.files.map(toPosix);
  if (!candidates.includes(EXTENSION_MANIFEST_FILE)) candidates.push(EXTENSION_MANIFEST_FILE);

  const narrowedByFiles = manifest.files !== undefined;
  if (manifest.files !== undefined) {
    const allowed = [EXTENSION_MANIFEST_FILE, ...manifestNamedPaths(manifest), ...manifest.files];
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
  await assertNamedPathsCopied(listing, manifest, files, base.rule);
  logInfo(
    EXTENSION_PACKAGE_LOG_COMPONENT,
    EXTENSION_PACKAGE_MESSAGES.packageSummary(manifest.name, files.length, base.rule, narrowedByFiles),
  );
  return { files, baseRule: base.rule, narrowedByFiles };
}

/** Copies the content of every listed file; a file whose real path left the root since the listing is skipped. */
export async function copyExtensionPackage(pkg: ExtensionPackage, sourceDir: string, targetDir: string): Promise<void> {
  const realRoot = (await realPathOf(sourceDir)) ?? path.resolve(sourceDir);
  for (const rel of pkg.files) {
    const parts = rel.split('/');
    const real = await realPathOf(path.join(sourceDir, ...parts));
    if (real === null || !isInside(realRoot, real)) continue;
    await copyFile(real, path.join(targetDir, ...parts));
  }
}
