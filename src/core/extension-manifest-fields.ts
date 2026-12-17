// The manifest fields `files` (DEC-025, REQ-020) and `settings` (DEC-017, REQ-016) of `extension.json`.
// Both are public API of the manifest. Lives apart from `extensions.ts`, which sits near the size
// ceiling; `validateManifest` calls these two parsers and re-exports the types.

import path from 'path';
import { relativePathError } from './extension-injections-schema.js';
import {
  EXTENSION_PACKAGE_MESSAGES,
  EXTENSION_SETTING_ENUM_TYPE,
  EXTENSION_SETTING_KEY_PATTERN,
  EXTENSION_SETTING_TYPES,
  FILES_PATH_SUBJECT,
  GIT_DIR_NAME,
} from './constants-extension-package.js';

export type ExtensionSettingType = typeof EXTENSION_SETTING_TYPES[number];

export interface ExtensionSetting {
  key: string;
  type: ExtensionSettingType;
  values?: string[];
  description?: string;
}

type ParsedField<T> = { ok: true; value: T } | { ok: false; error: string };

const TRAILING_SLASHES = /\/+$/;

/**
 * `files`: paths of files and folders relative to the extension root, a trailing `/` allowed (it
 * names a folder). Returned normalised (posix, no trailing `/`), without repeats, in manifest order.
 */
function parseFilesField(raw: unknown): ParsedField<string[]> {
  if (!Array.isArray(raw) || !raw.every((entry: unknown) => typeof entry === 'string')) {
    return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.filesNotArray };
  }

  const files: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const value = (raw[i] as string).replaceAll('\\', '/').replace(TRAILING_SLASHES, '');
    const reason = relativePathError(value, FILES_PATH_SUBJECT);
    if (reason) return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.filesBadPath(i, reason) };

    const normalized = path.posix.normalize(value).replace(TRAILING_SLASHES, '');
    if (normalized.split('/').includes(GIT_DIR_NAME)) {
      return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.filesGit(i) };
    }
    if (!files.includes(normalized)) files.push(normalized);
  }

  return { ok: true, value: files };
}

function isUniqueNonEmptyStrings(values: unknown): values is string[] {
  if (!Array.isArray(values) || values.length === 0) return false;
  if (!values.every((value: unknown) => typeof value === 'string' && value.length > 0)) return false;
  return new Set(values).size === values.length;
}

function isSettingType(value: unknown): value is ExtensionSettingType {
  return typeof value === 'string' && (EXTENSION_SETTING_TYPES as readonly string[]).includes(value);
}

/** `settings`: the keys an extension declares under `extensions.<name>.` of `config.yaml`. */
function parseSettingsField(raw: unknown): ParsedField<ExtensionSetting[]> {
  if (!Array.isArray(raw)) return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsNotArray };

  const settings: ExtensionSetting[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i] as Record<string, unknown> | null;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsNotArray };
    }

    const key = entry.key;
    if (typeof key !== 'string' || !EXTENSION_SETTING_KEY_PATTERN.test(key)) {
      return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsBadKey(i) };
    }
    if (seen.has(key)) return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsDuplicate(key) };

    const type = entry.type;
    if (!isSettingType(type)) return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsBadType(i) };

    if (type === EXTENSION_SETTING_ENUM_TYPE) {
      if (!isUniqueNonEmptyStrings(entry.values)) {
        return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsEnumValues(i) };
      }
    } else if (entry.values !== undefined) {
      return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsValuesNotAllowed(i) };
    }

    if (entry.description !== undefined && typeof entry.description !== 'string') {
      return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsBadDescription(i) };
    }

    seen.add(key);
    settings.push({
      key,
      type,
      ...(type === EXTENSION_SETTING_ENUM_TYPE ? { values: [...(entry.values as string[])] } : {}),
      ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
    });
  }

  // `a` and `a.b` cannot both hold values in config.yaml: one would have to be a section.
  for (const section of settings) {
    const nested = settings.find(other => other.key.startsWith(`${section.key}.`));
    if (nested) return { ok: false, error: EXTENSION_PACKAGE_MESSAGES.settingsOverlap(section.key, nested.key) };
  }

  return { ok: true, value: settings };
}

/** Both fields of a raw manifest; the result carries only the fields the manifest has. */
export function parseManifestFields(m: Record<string, unknown>): ParsedField<{ files?: string[]; settings?: ExtensionSetting[] }> {
  const value: { files?: string[]; settings?: ExtensionSetting[] } = {};
  if (m.files !== undefined) {
    const files = parseFilesField(m.files);
    if (!files.ok) return files;
    value.files = files.value;
  }
  if (m.settings !== undefined) {
    const settings = parseSettingsField(m.settings);
    if (!settings.ok) return settings;
    value.settings = settings.value;
  }
  return { ok: true, value };
}
