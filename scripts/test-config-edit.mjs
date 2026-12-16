#!/usr/bin/env node
// Scenarios of `unikit-ai config edit` without a terminal (GC-15, GC-17…GC-20): the prompt is a script
// that answers each question by its `name` from a queue and fails on a question it did not expect.
// GC-16 (no terminal → exit 4) is in scripts/test-config-cli.sh.
// Usage: node scripts/test-config-edit.mjs  (after `npm run build`)

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, 'dist', rel)).href);

const { runConfigEdit } = await load('cli/commands/config-edit.js');
const { runConfigGet } = await load('cli/commands/config.js');
const { CONFIG_EDIT_CHOICES } = await load('core/constants-config.js');

let passed = 0;
const failures = [];
function check(id, label, condition, detail = '') {
  if (condition) { passed++; return; }
  failures.push(`${id}: ${label}${detail ? ` — ${detail}` : ''}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unikit-config-edit-'));
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'skills', 'unikit', 'references', 'config-template.yaml'), 'utf8');
const PROJECT_TEXT = TEMPLATE
  .replace('{{LANGUAGE_UI}}', 'ru')
  .replace('{{LANGUAGE_ARTIFACTS}}', 'ru')
  .replace('{{GIT_ENABLED}}', 'true')
  .replace('{{GIT_BASE_BRANCH}}', 'development');

function newProject(name) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(path.join(dir, '.unikit'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.unikit.json'), JSON.stringify({ version: '3.1.2', language: 'en', engine: 'unity', agents: [] }));
  fs.writeFileSync(path.join(dir, '.unikit', 'config.yaml'), PROJECT_TEXT);
  return dir;
}
function newGlobal(name, text) {
  const dir = path.join(tmp, `global-${name}`);
  if (text !== undefined) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'config.yaml'), text);
  }
  return dir;
}
const envOf = (globalDir) => ({ ...process.env, UNIKIT_GLOBAL_DIR: globalDir });
const deps = (prompt, globalDir) => ({ prompt, stdinTTY: true, stdoutTTY: true, env: envOf(globalDir) });

/** A prompt that answers [name, value] pairs in order; `value` may be a function of the question. */
function scripted(answers, seen) {
  return async (questions) => {
    const question = questions[0];
    seen.push(question);
    const next = answers.shift();
    if (!next) throw new Error(`no answer left for the question "${question.name}"`);
    const [name, value] = next;
    if (name !== question.name) throw new Error(`expected the question "${name}", got "${question.name}"`);
    const answer = typeof value === 'function' ? value(question) : value;
    if (question.validate) {
      const verdict = question.validate(answer);
      if (verdict !== true) throw new Error(`validate refused "${answer}": ${verdict}`);
    }
    return { [question.name]: answer };
  };
}

async function quietly(run) {
  const log = console.log;
  const error = console.error;
  const out = [];
  console.log = (...args) => out.push(args.join(' '));
  console.error = (...args) => out.push(args.join(' '));
  try {
    return { result: await run(), out };
  } finally {
    console.log = log;
    console.error = error;
  }
}

const changed = (before, after) => {
  const a = before.split('\n');
  const b = after.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(b[i]);
  return out;
};
const choiceNames = (question) => (question.choices ?? []).map(choice => choice.name ?? '').filter(Boolean);

try {
  // GC-15: in a project, edit the project file: one line changes
  {
    const project = newProject('gc15');
    const global = newGlobal('gc15');
    const seen = [];
    const prompt = scripted([
      ['target', 'project'],
      ['row', 'git.base_branch'],
      ['value', CONFIG_EDIT_CHOICES.enter],
      ['input', 'main'],
      ['row', CONFIG_EDIT_CHOICES.save],
    ], seen);
    const { result } = await quietly(() => runConfigEdit(project, {}, deps(prompt, global)));
    const after = fs.readFileSync(path.join(project, '.unikit', 'config.yaml'), 'utf8');
    check('GC-15', 'exit 0', result === 0, String(result));
    check('GC-15', 'one line changes to base_branch: main', JSON.stringify(changed(PROJECT_TEXT, after)) === JSON.stringify(['  base_branch: main']), JSON.stringify(changed(PROJECT_TEXT, after)));
    check('GC-15', 'the global folder is not created', !fs.existsSync(global));
    const rowQuestion = seen.find(question => question.name === 'row');
    check('GC-15', 'the table pages 20 rows', rowQuestion?.pageSize === 20);
  }

  // GC-17: removing a project value shows what will apply, and the global value then answers
  {
    const project = newProject('gc17');
    const global = newGlobal('gc17', 'language:\n  ui: en\n');
    const seen = [];
    let removeName = '';
    const prompt = scripted([
      ['target', 'project'],
      ['row', 'language.ui'],
      ['value', (question) => {
        const remove = question.choices.find(choice => choice.value === CONFIG_EDIT_CHOICES.remove);
        removeName = remove?.name ?? '';
        return CONFIG_EDIT_CHOICES.remove;
      }],
      ['row', CONFIG_EDIT_CHOICES.save],
    ], seen);
    const { result } = await quietly(() => runConfigEdit(project, {}, deps(prompt, global)));
    check('GC-17', 'exit 0', result === 0);
    check('GC-17', 'the remove choice names the global value', removeName.includes('the global value will apply: en'), removeName);
    const { result: get } = await quietly(() => runConfigGet(project, 'language.ui', {}, envOf(global)));
    check('GC-17', 'the global value now answers', get.source === 'global' && get.value === 'en', JSON.stringify(get));
    const afterRows = seen.filter(question => question.name === 'row');
    check('GC-17', 'the table recomputes EFFECTIVE before saving', afterRows.length === 2
      && choiceNames(afterRows[1]).some(name => name.startsWith('language.ui') && name.includes('en (global)') && name.endsWith(' *')),
    JSON.stringify(choiceNames(afterRows[1] ?? {}).filter(name => name.startsWith('language.ui'))));
  }

  // GC-18: outside a project the global file is edited without a question, one value column
  {
    const outside = path.join(tmp, 'outside');
    fs.mkdirSync(outside, { recursive: true });
    const global = newGlobal('gc18');
    const seen = [];
    let rowLabel = '';
    const prompt = scripted([
      ['row', (question) => {
        const row = question.choices.find(choice => choice.value === 'git.branch_prefix');
        rowLabel = row?.name ?? '';
        return 'git.branch_prefix';
      }],
      ['value', CONFIG_EDIT_CHOICES.enter],
      ['input', 'feat/'],
      ['row', CONFIG_EDIT_CHOICES.save],
    ], seen);
    const { result } = await quietly(() => runConfigEdit(outside, {}, deps(prompt, global)));
    check('GC-18', 'exit 0 without a target question', result === 0 && !seen.some(question => question.name === 'target'));
    check('GC-18', 'a row has the key, one value cell and EFFECTIVE', /^git\.branch_prefix\s+—\s+—$/.test(rowLabel), JSON.stringify(rowLabel));
    const written = fs.readFileSync(path.join(global, 'config.yaml'), 'utf8');
    check('GC-18', 'the global file is created with its header', written.startsWith('# UniKit global settings') && written.endsWith('git:\n  branch_prefix: feat/\n'), JSON.stringify(written));
  }

  // GC-19: quit with an unsaved change asks; "no" goes back, "yes" leaves the file as it was
  {
    const project = newProject('gc19');
    const global = newGlobal('gc19');
    const seen = [];
    const prompt = scripted([
      ['target', 'project'],
      ['row', 'git.pull_requests.max_level'],
      ['value', 'merge'],
      ['row', CONFIG_EDIT_CHOICES.quit],
      ['confirm', false],
      ['row', CONFIG_EDIT_CHOICES.quit],
      ['confirm', true],
    ], seen);
    const { result } = await quietly(() => runConfigEdit(project, {}, deps(prompt, global)));
    const after = fs.readFileSync(path.join(project, '.unikit', 'config.yaml'), 'utf8');
    check('GC-19', 'exit 0', result === 0);
    check('GC-19', 'the file is byte for byte the same', after === PROJECT_TEXT);
    check('GC-19', 'the confirm defaults to no', seen.find(question => question.name === 'confirm')?.default === false);
  }

  // GC-20: an edit the file refuses (flow style) is reported, nothing is written, the loop goes on
  {
    const outside = path.join(tmp, 'outside-gc20');
    fs.mkdirSync(outside, { recursive: true });
    const flow = 'git: {enabled: true}\n';
    const global = newGlobal('gc20', flow);
    const seen = [];
    const prompt = scripted([
      ['row', 'git.enabled'],
      ['value', 'false'],
      ['row', CONFIG_EDIT_CHOICES.save],
      ['row', CONFIG_EDIT_CHOICES.quit],
      ['confirm', true],
    ], seen);
    const { result, out } = await quietly(() => runConfigEdit(outside, {}, deps(prompt, global)));
    check('GC-20', 'exit 0', result === 0);
    check('GC-20', 'the refusal is printed', out.some(line => line.includes('git.enabled') && line.includes('flow style')), JSON.stringify(out.filter(line => line.includes('git.enabled'))));
    check('GC-20', 'the file is untouched', fs.readFileSync(path.join(global, 'config.yaml'), 'utf8') === flow);
    check('GC-20', 'the table is shown again after the refusal', seen.filter(question => question.name === 'row').length === 3);
  }

  // Both flags: exit 3, before any question
  {
    const project = newProject('flags');
    const seen = [];
    const { result } = await quietly(() => runConfigEdit(project, { project: true, global: true }, deps(scripted([], seen), newGlobal('flags'))));
    check('GC-15', 'both flags exit 3 without a question', result === 3 && seen.length === 0);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log(`config-edit: ${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`config-edit: ${passed} checks passed (GC-15, GC-17…GC-20)`);
