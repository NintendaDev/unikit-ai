// --- CLI: unikit-ai config edit [--project|--global] ---
// A table to edit ONE settings file per run (DEC-015, ADR-0002 Decision 6): in a project the command
// asks once which file, outside a project it opens the global file; the other file is shown read-only
// and the value in effect is recomputed before anything is saved; the save is one atomic write on
// exit. Without a terminal: exit 4 and a pointer to `config set` / `config unset`. `inquirer` is
// loaded lazily, and the prompt is injectable so the flow is tested without a terminal.

import type inquirer from 'inquirer';
import chalk from 'chalk';
import { EXIT } from './rules.js';
import { failWith, projectDirOf, PROJECT_CONFIG_DISPLAY, runAtBoundary, type ConfigLayerOptions } from './config.js';
import { isPromptCancellation } from '../wizard/provider-rules.js';
import { loadCatalog, parseCliValue, type CatalogEntry } from '../../core/config-layers/catalog.js';
import {
  getAtPath, readConfigLayer, readConfigLayers, reportIgnoredLayers, unusableLayerMessage, type ConfigLayer, type ConfigLayers,
} from '../../core/config-layers/layers.js';
import {
  buildEditRows, computeWidths, formatHeader, formatRowLabel, groupTitle, removalEffect,
  type EditRow, type EditTarget, type PendingChange,
} from '../../core/config-layers/table.js';
import {
  ConfigEditError, ConfigWriteError, setValueInText, unsetValueInText, writeConfigTextAtomic,
} from '../../core/config-layers/yaml-edit.js';
import {
  CONFIG_BOOL_DOMAIN, CONFIG_EDIT_CHOICES, CONFIG_EDIT_MESSAGES, CONFIG_EDIT_PAGE_SIZE, CONFIG_LOG_COMPONENT,
  CONFIG_MESSAGES, GLOBAL_CONFIG_HEADER,
} from '../../core/constants-config.js';
import { logInfo } from '../../utils/log.js';

export type ConfigEditOptions = ConfigLayerOptions;

export interface ConfigEditDeps {
  prompt?: typeof inquirer.prompt;
  stdinTTY?: boolean;
  stdoutTTY?: boolean;
  env?: NodeJS.ProcessEnv;
}

type Prompt = (questions: unknown[]) => Promise<Record<string, unknown>>;
type SeparatorClass = new (line?: string) => unknown;

interface Session {
  prompt: Prompt;
  Separator: SeparatorClass;
  target: EditTarget;
  inProject: boolean;
  layers: ConfigLayers;
  catalog: CatalogEntry[];
  layer: ConfigLayer;
  display: string;
  pending: Map<string, PendingChange>;
}

/** The file to edit, or the exit code that refuses the run. */
async function chooseTarget(
  options: ConfigEditOptions,
  projectDir: string | null,
  layers: ConfigLayers,
  prompt: Prompt,
): Promise<{ ok: true; target: EditTarget } | { ok: false; code: number }> {
  if (options.global) return { ok: true, target: 'global' };
  if (options.project) {
    if (projectDir === null) return { ok: false, code: failWith(EXIT.NOT_FOUND, CONFIG_MESSAGES.notAProject).code };
    if (!layers.project?.exists) return { ok: false, code: failWith(EXIT.NOT_FOUND, CONFIG_MESSAGES.noProjectFile).code };
    return { ok: true, target: 'project' };
  }
  if (projectDir === null) return { ok: true, target: 'global' };
  if (!layers.project?.exists) {
    console.log(chalk.dim(CONFIG_EDIT_MESSAGES.noProjectFile));
    return { ok: true, target: 'global' };
  }
  const answer = await prompt([{
    type: 'list',
    name: 'target',
    message: CONFIG_EDIT_MESSAGES.whichFile,
    default: 'project',
    choices: [
      { name: CONFIG_EDIT_MESSAGES.fileGlobal(layers.global.path), value: 'global' },
      { name: CONFIG_EDIT_MESSAGES.fileProject, value: 'project' },
    ],
  }]);
  return { ok: true, target: answer.target === 'project' ? 'project' : 'global' };
}

function originalValue(session: Session, row: EditRow): { found: boolean; value: unknown } {
  return getAtPath(session.layer.data, row.segments);
}

/** Record a change; a value equal to what the file holds drops the change instead. */
function recordChange(session: Session, row: EditRow, change: PendingChange): void {
  const original = originalValue(session, row);
  const same = change.kind === 'set' ? original.found && original.value === change.value : !original.found;
  if (same) session.pending.delete(row.key);
  else session.pending.set(row.key, change);
}

/** The value question of one row; returns without a change on "back". */
async function editRow(session: Session, row: EditRow): Promise<void> {
  const { prompt, Separator } = session;
  const choices: unknown[] = [];
  if (row.entry.type === 'enum') {
    for (const value of row.entry.values ?? []) choices.push({ name: value, value });
  } else if (row.entry.type === 'bool') {
    for (const value of CONFIG_BOOL_DOMAIN) choices.push({ name: value, value });
  } else {
    choices.push({ name: CONFIG_EDIT_MESSAGES.enter, value: CONFIG_EDIT_CHOICES.enter });
  }
  if (row.edit.set) {
    choices.push({ name: CONFIG_EDIT_MESSAGES.remove(removalEffect(row, session.target)), value: CONFIG_EDIT_CHOICES.remove });
  }
  choices.push(new Separator(), { name: CONFIG_EDIT_MESSAGES.back, value: CONFIG_EDIT_CHOICES.back });

  const picked = String((await prompt([{
    type: 'list', name: 'value', message: CONFIG_EDIT_MESSAGES.pickValue(row.key, row.entry.type), choices,
  }])).value);
  if (picked === CONFIG_EDIT_CHOICES.back) return;
  if (picked === CONFIG_EDIT_CHOICES.remove) {
    recordChange(session, row, { kind: 'unset' });
    return;
  }

  let raw = picked;
  if (picked === CONFIG_EDIT_CHOICES.enter) {
    raw = String((await prompt([{
      type: 'input',
      name: 'input',
      message: CONFIG_EDIT_MESSAGES.enterValue(row.key),
      default: row.edit.set && row.edit.value !== null ? String(row.edit.value) : undefined,
      validate: (input: string) => {
        const parsed = parseCliValue(input, row.entry);
        return parsed.ok ? true : parsed.error;
      },
    }])).input);
    // Nothing typed (no value to keep as the default): no change.
    if (raw.length === 0) return;
  }
  const parsed = parseCliValue(raw, row.entry);
  if (parsed.ok) recordChange(session, row, { kind: 'set', value: parsed.value });
}

/**
 * Apply every pending change in the order of the rows and write once; false when the save is refused
 * (the changes stay pending). The file is read again first: a change somebody made to it while the
 * table was open is kept, and the edits go on top of it.
 */
async function save(session: Session, rows: readonly EditRow[]): Promise<boolean> {
  const current = await readConfigLayer(session.layer.name, session.layer.path);
  if (current.exists && current.error !== null) {
    console.error(chalk.red(unusableLayerMessage(current)));
    return false;
  }
  if (session.target === 'project' && !current.exists) {
    console.error(chalk.red(CONFIG_MESSAGES.noProjectFile));
    return false;
  }
  if (current.text !== session.layer.text) console.log(chalk.yellow(CONFIG_EDIT_MESSAGES.fileChanged(session.display)));
  let text = current.text ?? GLOBAL_CONFIG_HEADER;
  for (const row of rows) {
    const change = session.pending.get(row.key);
    if (!change) continue;
    try {
      text = change.kind === 'set'
        ? setValueInText(text, row.segments, change.value)
        : unsetValueInText(text, row.segments).text;
    } catch (error) {
      if (!(error instanceof ConfigEditError)) throw error;
      console.error(chalk.red(CONFIG_EDIT_MESSAGES.editError(row.key, error.message)));
      return false;
    }
  }
  try {
    await writeConfigTextAtomic(session.layer.path, text);
  } catch (error) {
    if (!(error instanceof ConfigWriteError)) throw error;
    console.error(chalk.red(error.message));
    return false;
  }
  console.log(chalk.green(CONFIG_EDIT_MESSAGES.saved(session.pending.size, session.display)));
  return true;
}

async function runTable(session: Session): Promise<number> {
  let lastKey: string | undefined;
  for (;;) {
    const rows = buildEditRows(session.catalog, session.layers, session.target, session.inProject, session.pending);
    logInfo(CONFIG_LOG_COMPONENT, CONFIG_EDIT_MESSAGES.state(session.target, rows.length, session.pending.size));
    const widths = computeWidths(rows, session.target);
    const header = formatHeader(session.target, session.inProject, widths);

    const choices: unknown[] = [];
    rows.forEach((row, i) => {
      const title = groupTitle(row, i === 0 ? null : rows[i - 1]);
      if (title !== null) choices.push(new session.Separator(title));
      choices.push({ name: formatRowLabel(row, widths), value: row.key });
    });
    choices.push(
      new session.Separator(),
      { name: CONFIG_EDIT_MESSAGES.save, value: CONFIG_EDIT_CHOICES.save },
      { name: CONFIG_EDIT_MESSAGES.quit, value: CONFIG_EDIT_CHOICES.quit },
    );

    const picked = String((await session.prompt([{
      type: 'list', name: 'row', message: CONFIG_EDIT_MESSAGES.table(header), choices,
      pageSize: CONFIG_EDIT_PAGE_SIZE, default: lastKey,
    }])).row);

    if (picked === CONFIG_EDIT_CHOICES.save) {
      if (session.pending.size === 0 || await save(session, rows)) return EXIT.SUCCESS;
      continue;
    }
    if (picked === CONFIG_EDIT_CHOICES.quit) {
      if (session.pending.size === 0) return EXIT.SUCCESS;
      const answer = await session.prompt([{
        type: 'confirm', name: 'confirm', message: CONFIG_EDIT_MESSAGES.discard(session.pending.size), default: false,
      }]);
      if (answer.confirm === true) return EXIT.SUCCESS;
      continue;
    }

    const row = rows.find(candidate => candidate.key === picked);
    if (row) await editRow(session, row);
    lastKey = picked;
  }
}

/** Returns the exit code: 0 on save or quit (and on Ctrl+C — nothing is written). */
export async function runConfigEdit(cwd: string, options: ConfigEditOptions = {}, deps: ConfigEditDeps = {}): Promise<number> {
  if (options.project && options.global) return failWith(EXIT.INVALID_ARGS, CONFIG_MESSAGES.bothFlags).code;

  const interactive = (deps.stdinTTY ?? process.stdin.isTTY) && (deps.stdoutTTY ?? process.stdout.isTTY);
  if (!interactive) return failWith(EXIT.NOT_PERMITTED, CONFIG_EDIT_MESSAGES.needsTty).code;

  const inquirerModule = (await import('inquirer')).default;
  const prompt = (deps.prompt ?? inquirerModule.prompt) as unknown as Prompt;
  const Separator = inquirerModule.Separator as unknown as SeparatorClass;
  const env = deps.env ?? process.env;

  try {
    const projectDir = await projectDirOf(cwd);
    const layers = await readConfigLayers(projectDir, env);
    reportIgnoredLayers(layers);
    const chosen = await chooseTarget(options, projectDir, layers, prompt);
    if (!chosen.ok) return chosen.code;

    const layer = chosen.target === 'project' ? layers.project as ConfigLayer : layers.global;
    if (layer.exists && layer.error !== null) {
      return failWith(EXIT.VALIDATION_FAILED, unusableLayerMessage(layer)).code;
    }
    const { entries } = await loadCatalog(projectDir);
    return await runTable({
      prompt,
      Separator,
      target: chosen.target,
      inProject: projectDir !== null,
      layers,
      catalog: entries,
      layer,
      display: chosen.target === 'project' ? PROJECT_CONFIG_DISPLAY : layer.path,
      pending: new Map(),
    });
  } catch (error) {
    if (isPromptCancellation(error)) return EXIT.SUCCESS;
    throw error;
  }
}

/** The command: the same CLI boundary as get / set / unset — an unexpected error is its message and exit 1, never a stack trace. */
export async function configEditCommand(options: ConfigEditOptions = {}): Promise<void> {
  await runAtBoundary(async () => ({ code: await runConfigEdit(process.cwd(), options) }));
}
