// --- Structured logger with verbose gate ---
// INFO logs only appear when verbose=true.
// WARN and ERROR always appear.
// Format: [LEVEL][Component] message

let _verbose = false;
let _infoToStderr = false;

export function setVerbose(value: boolean): void {
  _verbose = value;
}

/**
 * Send INFO lines to stderr instead of stdout — for a command whose stdout is a machine-read answer
 * (`config get --json`), so `--verbose` never puts a log line in front of the JSON.
 */
export function setInfoToStderr(value: boolean): void {
  _infoToStderr = value;
}

export function logInfo(component: string, message: string): void {
  if (_verbose) {
    const line = `[INFO][${component}] ${message}`;
    if (_infoToStderr) console.error(line);
    else console.log(line);
  }
}

export function logWarn(component: string, message: string): void {
  console.warn(`[WARN][${component}] ${message}`);
}

export function logError(component: string, message: string): void {
  console.error(`[ERROR][${component}] ${message}`);
}
