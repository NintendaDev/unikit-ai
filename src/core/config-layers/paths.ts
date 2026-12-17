// Where the two settings layers live. The global folder is `~/.unikit`, moved by `UNIKIT_GLOBAL_DIR`
// (REQ-011); it is never created here — only a write of `unikit-ai config` creates it.

import os from 'os';
import path from 'path';
import { CONFIG_FILE_NAME, UNIKIT_GLOBAL_DIR_ENV } from '../constants-config.js';
import { UNIKIT_DIR } from '../constants.js';

const HOME_PREFIX = /^~(?=$|[\\/])/;

export function resolveGlobalConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[UNIKIT_GLOBAL_DIR_ENV]?.trim();
  if (override) return path.resolve(override.replace(HOME_PREFIX, os.homedir()));
  return path.join(os.homedir(), UNIKIT_DIR);
}

export function globalConfigPath(env?: NodeJS.ProcessEnv): string {
  return path.join(resolveGlobalConfigDir(env), CONFIG_FILE_NAME);
}

/** `<projectDir>/.unikit/config.yaml`. */
export function projectConfigPath(projectDir: string): string {
  return path.join(projectDir, UNIKIT_DIR, CONFIG_FILE_NAME);
}
