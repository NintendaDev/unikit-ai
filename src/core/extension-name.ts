// The name rules of an extension. `validateExtensionName` reads every manifest, installed ones too, and
// still accepts a dot (DEC-024: an installed extension with a dot keeps working); a NEW extension is
// checked by `validateNewExtensionName` as well, which refuses the dot (DEC-023) so that the settings
// path `extensions.<name>.<key>` splits at dots one way. Both are re-exported from `extensions.ts`.

import path from 'path';
import { EXT_NEW_NAME_PATTERN, EXTENSION_PACKAGE_MESSAGES } from './constants-extension-package.js';

const EXT_NAME_PATTERN = /^[a-zA-Z0-9_@][\w.@/-]*$/;

export function validateExtensionName(name: string): string | null {
  if (!name) return 'Extension name is required';
  if (name.includes('..')) return 'Extension name must not contain ".." (path traversal)';
  if (path.isAbsolute(name)) return 'Extension name must not be an absolute path';
  if (!EXT_NAME_PATTERN.test(name)) {
    return `Extension name must start with alphanumeric/_ /@ and contain only word chars, dots, @, /, -`;
  }

  return null;
}

/** Stricter check for a NEW extension (`extension add` of a name not yet installed). */
export function validateNewExtensionName(name: string): string | null {
  const baseError = validateExtensionName(name);
  if (baseError) return baseError;
  if (name.includes('.')) return EXTENSION_PACKAGE_MESSAGES.nameDotError;
  if (!EXT_NEW_NAME_PATTERN.test(name)) return EXTENSION_PACKAGE_MESSAGES.nameNewPattern;

  return null;
}
