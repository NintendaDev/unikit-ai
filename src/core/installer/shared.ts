// Shared low-level helpers for the installer modules.
//
// These collapse patterns that were previously duplicated across the
// installer monolith: the subagent TemplateVars literal (x4), the
// "Could not <action>" install/update warning (x5), the
// logInfo + readSourceForAgent loading pair (x4), the inline `.md`
// filename predicate / suffix strip, and the subagent render (x3 → one).
// Centralizing them keeps the exact runtime text and behaviour while removing
// the TS-level copies.

import { createHash } from 'crypto';
import path from 'path';
import { readSourceForAgent } from '../agent-filter.js';
import { systemDir } from '../constants.js';
import { SYSTEM_PATH_VARS } from '../constants-template.js';
import { buildEngineVars, processTemplate, UNIKIT_DIR_VARS } from '../template.js';
import type { TemplateVars } from '../template.js';
import { getTransformer } from '../transformer.js';
import { getDataDir, readTextFile, writeTextFile } from '../../utils/fs.js';
import { logInfo, logWarn } from '../../utils/log.js';
import { applyEngineFilter } from '../engine-filter.js';

// --- Content hashing ---

/** SHA-256 of a UTF-8 string. Used for rule-content drift detection. */
export function computeContentHash(content: string): string {
  return createHash('sha256').update(content, 'utf-8').digest('hex');
}

// --- Markdown filename helpers ---

/** True when `file` ends in `.md`. */
export function isMarkdownFile(file: string): boolean {
  return file.endsWith('.md');
}

/** Strip a trailing `.md` extension from a filename (no-op otherwise). */
export function stripMdExtension(file: string): string {
  return file.replace(/\.md$/, '');
}

// --- Template vars ---

/**
 * Build the TemplateVars used for subagents and system assets. All agent-level
 * slots are blank (subagents/system files are agent-agnostic); when an engine
 * id is supplied the engine vars are layered on top. `selfName` is the
 * `{{self_name}}` identity for the rendered artifact. The system-file paths are
 * the exception to "blank": they depend on neither agent nor engine, so a
 * subagent file or `dev-principles.md` gets the same value as a skill does.
 */
export function buildSubagentTemplateVars(
  selfName: string,
  engineId?: string,
  mcpBridgeCode?: string | null,
): TemplateVars {
  const vars: TemplateVars = {
    skills_dir: '',
    home_skills_dir: '',
    settings_file: '',
    skills_cli_agent_flag: '',
    self_name: selfName,
    engine_name: '',
    engine_code_language: '',
    engine_bridge_mcp_code: '',
    // agent-neutral: subagent files and system assets carry no delegation profile
    agent_id: '',
    agent_reader_type: '',
    agent_worker_type: '',
    agent_model_default: '',
    agent_call_reader: '',
    agent_call_worker: '',
    agent_call_worker_quoted: '',
    agent_skill_call_form: '',
    // Not blank, unlike the agent slots: a subagent file gets the two folders too (REQ-012).
    ...UNIKIT_DIR_VARS,
    ...SYSTEM_PATH_VARS,
  };
  if (engineId) {
    Object.assign(vars, buildEngineVars(engineId, mcpBridgeCode));
  }
  return vars;
}

// --- Source loading ---

/**
 * Read a skill/subagent source file through the agent filter, logging the
 * load. Thin wrapper over {@link readSourceForAgent} that preserves the
 * `loading <path> via readSourceForAgent(<agent>)` trace from the monolith.
 */
export async function loadSourceForAgent(filePath: string, agentId: string): Promise<string | null> {
  logInfo('installer', `loading ${filePath} via readSourceForAgent(${agentId})`);
  return readSourceForAgent(filePath, agentId);
}

/**
 * The one place a subagent source becomes installed text: agent-filter → engine-filter →
 * `{{var}}` substitution → transformSubagent (the agent's own hook — Kimi only; every other
 * agent's file is the substituted text, byte for byte). `init`, `update` and `extension add`
 * all render through here, so they cannot disagree about what a file looks like. The subagent
 * hash already carries `engine:<id>`, so an engine switch reinstalls the file by itself.
 *
 * @returns the file text, or `null` when the source is missing or empty (callers skip it).
 */
export async function renderSubagent(
  sourcePath: string,
  agentId: string,
  subagentName: string,
  engineId?: string,
  mcpBridgeCode?: string | null,
): Promise<string | null> {
  const content = await loadSourceForAgent(sourcePath, agentId);
  if (!content) return null;

  const engineFiltered = applyEngineFilter(content, engineId).content;
  const processed = processTemplate(engineFiltered, buildSubagentTemplateVars(subagentName, engineId, mcpBridgeCode));
  const rendered = getTransformer(agentId).transformSubagent?.(subagentName, processed) ?? processed;
  logInfo('installer', `rendered subagent ${subagentName} for ${agentId}`);
  return rendered;
}

// --- Warnings ---

/**
 * Emit the canonical install/update failure warning. `action` is the verb
 * phrase (e.g. `install skill`, `update subagent`) so the rendered text
 * matches the original `Warning: Could not <action> "<name>": <error>` form.
 */
export function warnActionFailed(action: string, name: string, error: unknown): void {
  console.warn(`Warning: Could not ${action} "${name}": ${error}`);
}

// --- Flat system assets ---

/**
 * Copy one `data/<fileName>` into `.unikit/system/<fileName>` verbatim — the shared body of
 * every flat, substitution-free, non-hash-tracked contract (`system-assets.ts`,
 * `system-contracts.ts`). A missing source is a skip with a warning, never an abort: one absent
 * contract is not a reason to fail init/update.
 */
export async function installFlatSystemAsset(projectDir: string, fileName: string, component: string): Promise<void> {
  const content = await readTextFile(path.join(getDataDir(), fileName));
  if (!content) {
    logWarn(component, `${fileName} not found in data/, skipping`);
    return;
  }

  await writeTextFile(path.join(systemDir(projectDir), fileName), content);
  logInfo(component, `installed .unikit/system/${fileName}`);
}
