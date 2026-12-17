// --- CLI: unikit-ai config list ---
// Every key of the framework catalog (the template) and of the installed extensions' `settings`, plus
// the keys either file holds that no catalog declares, with the value of each file and the value in
// effect. `--project` / `--global` show one file. The section of an installed extension with a dot in
// its name is listed like any other (grouping by name needs no path, DEC-024).

import chalk from 'chalk';
import { EXIT } from './rules.js';
import {
  failWith, projectDirOf, readLayerOf, runAtBoundary, type ConfigCommandResult, type ConfigReadOptions,
} from './config.js';
import { setInfoToStderr } from '../../utils/log.js';
import { loadCatalog } from '../../core/config-layers/catalog.js';
import {
  getAtPath, readConfigLayers, reportIgnoredLayers, resolveValue,
  type ConfigLayerName, type ConfigLayers,
} from '../../core/config-layers/layers.js';
import { collectConfigRows, type ConfigRow } from '../../core/config-layers/rows.js';
import { formatCell } from '../../core/config-layers/format.js';
import {
  CONFIG_ABSENT_MARK, CONFIG_LIST_COLUMNS, CONFIG_LIST_RULE, CONFIG_MESSAGES,
} from '../../core/constants-config.js';

const COLUMN_GAP = '  ';

interface ListLine {
  row: ConfigRow;
  project: { found: boolean; value: unknown } | null;
  global: { found: boolean; value: unknown } | null;
  value: unknown;
  source: string;
}

function layerValue(layers: ConfigLayers, name: ConfigLayerName, segments: readonly string[]): { found: boolean; value: unknown } {
  const data = name === 'project' ? layers.project?.data ?? null : layers.global.data;
  return getAtPath(data, segments);
}

function buildLines(rows: readonly ConfigRow[], layers: ConfigLayers, inProject: boolean, only?: ConfigLayerName): ListLine[] {
  return rows.map(row => {
    const { value, source } = resolveValue(layers, row.segments, only);
    const showProject = inProject && (only === undefined || only === 'project');
    const showGlobal = only === undefined || only === 'global';
    return {
      row,
      project: showProject ? layerValue(layers, 'project', row.segments) : null,
      global: showGlobal ? layerValue(layers, 'global', row.segments) : null,
      value,
      source,
    };
  });
}

function toJson(line: ListLine): Record<string, unknown> {
  const json: Record<string, unknown> = { key: line.row.key, type: line.row.entry.type };
  if (line.row.entry.values) json.values = line.row.entry.values;
  if (line.project?.found) json.project = line.project.value;
  if (line.global?.found) json.global = line.global.value;
  json.value = line.value ?? null;
  json.source = line.source;
  return json;
}

function effectiveCell(line: ListLine): string {
  return line.source === 'unset' ? CONFIG_ABSENT_MARK : CONFIG_MESSAGES.effective(formatCell(true, line.value), line.source);
}

function printTable(lines: readonly ListLine[], inProject: boolean, only?: ConfigLayerName): void {
  const columns: { title: string; cell: (line: ListLine) => string }[] = [
    { title: CONFIG_LIST_COLUMNS.key, cell: line => line.row.key },
  ];
  if (only === undefined) {
    if (inProject) columns.push({ title: CONFIG_LIST_COLUMNS.project, cell: line => formatCell(line.project?.found ?? false, line.project?.value) });
    columns.push({ title: CONFIG_LIST_COLUMNS.global, cell: line => formatCell(line.global?.found ?? false, line.global?.value) });
    columns.push({ title: CONFIG_LIST_COLUMNS.effective, cell: effectiveCell });
  } else {
    const title = only === 'project' ? CONFIG_LIST_COLUMNS.project : CONFIG_LIST_COLUMNS.global;
    columns.push({ title, cell: line => formatCell(line[only]?.found ?? false, line[only]?.value) });
  }

  const cells = lines.map(line => columns.map(column => column.cell(line)));
  const widths = columns.map((column, i) => Math.max(column.title.length, ...cells.map(row => row[i].length)));
  const render = (values: readonly string[]): string => values
    .map((value, i) => (i === values.length - 1 ? value : value.padEnd(widths[i])))
    .join(COLUMN_GAP);

  console.log(chalk.bold(render(columns.map(column => column.title))));
  let section: string | null = null;
  lines.forEach((line, i) => {
    if (line.row.section !== section) {
      section = line.row.section;
      console.log(chalk.dim(CONFIG_LIST_RULE.repeat(widths.reduce((sum, width) => sum + width, 0) + COLUMN_GAP.length * (widths.length - 1))));
    }
    console.log(render(cells[i]));
  });
}

export async function runConfigList(
  cwd: string,
  options: ConfigReadOptions = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigCommandResult> {
  const layerChoice = readLayerOf(options);
  if (!layerChoice.ok) return failWith(EXIT.INVALID_ARGS, CONFIG_MESSAGES.bothFlags);

  if (options.json) setInfoToStderr(true);
  try {
    return await listKeys(cwd, options, env, layerChoice.only);
  } finally {
    setInfoToStderr(false);
  }
}

async function listKeys(cwd: string, options: ConfigReadOptions, env: NodeJS.ProcessEnv, only?: ConfigLayerName): Promise<ConfigCommandResult> {
  const projectDir = await projectDirOf(cwd);
  const { entries } = await loadCatalog(projectDir);
  const layers = await readConfigLayers(projectDir, env);
  reportIgnoredLayers(layers);

  const lines = buildLines(collectConfigRows(entries, layers), layers, projectDir !== null, only);
  if (options.json) {
    console.log(JSON.stringify(lines.map(toJson), null, 2));
  } else {
    printTable(lines, projectDir !== null, only);
  }
  return { code: EXIT.SUCCESS };
}

export async function configListCommand(options: ConfigReadOptions = {}): Promise<void> {
  await runAtBoundary(() => runConfigList(process.cwd(), options));
}
