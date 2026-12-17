#!/usr/bin/env node
// Unit tests of the settings layers (`src/core/config-layers/`): paths, reading and the merge rule,
// the edit at the range of one node, the key catalog, the parse of keys and values, and the two
// template variables of the folders — GC-u1…GC-u21. Every write test runs on the REAL template
// (`skills/unikit/references/config-template.yaml`, the four substitutions filled in).
// Usage: node scripts/test-config-layers.mjs  (after `npm run build`)

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, 'dist', rel)).href);

const { resolveGlobalConfigDir } = await load('core/config-layers/paths.js');
const { readConfigLayer, resolveValue, reportIgnoredLayers, parseConfigText } = await load('core/config-layers/layers.js');
const yamlEdit = await load('core/config-layers/yaml-edit.js');
const { setValueInText, unsetValueInText, writeConfigTextAtomic, ConfigEditError } = yamlEdit;
const { loadFrameworkCatalog, parseConfigKey, parseCliValue } = await load('core/config-layers/catalog.js');
const { processTemplate, buildTemplateVars } = await load('core/template.js');
const { getAgentConfig } = await load('core/agents.js');
const YAML = (await import(pathToFileURL(path.join(ROOT, 'node_modules', 'yaml', 'dist', 'index.js')).href)).default;

let passed = 0;
const failures = [];
function check(id, label, condition, detail = '') {
  if (condition) { passed++; return; }
  failures.push(`${id}: ${label}${detail ? ` — ${detail}` : ''}`);
}
/** The result of an edit, or `ERROR <message>` — a refused edit must not stop the other checks. */
function attempt(fn) {
  try { return fn(); } catch (error) { return `ERROR ${error.message}`; }
}
function throwsCode(fn, code) {
  try { fn(); return false; } catch (error) { return error instanceof ConfigEditError && error.code === code; }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'unikit-config-layers-'));
const TEMPLATE = fs.readFileSync(path.join(ROOT, 'skills', 'unikit', 'references', 'config-template.yaml'), 'utf8');
const PROJECT = TEMPLATE
  .replace('{{LANGUAGE_UI}}', 'ru')
  .replace('{{LANGUAGE_ARTIFACTS}}', 'ru')
  .replace('{{GIT_ENABLED}}', 'true')
  .replace('{{GIT_BASE_BRANCH}}', 'development');
const lines = (text) => text.split('\n');
function changedLines(before, after) {
  const a = lines(before);
  const b = lines(after);
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push({ i, before: a[i], after: b[i] });
  return out;
}
const layer = (name, text) => {
  const { data, error } = parseConfigText(text);
  return { name, path: `${name}.yaml`, exists: true, text, data, error };
};

try {
  // GC-u1: the global folder
  check('GC-u1', 'UNIKIT_GLOBAL_DIR is used as given', resolveGlobalConfigDir({ UNIKIT_GLOBAL_DIR: tmp }) === path.resolve(tmp));
  check('GC-u1', '~ expands to the home folder', resolveGlobalConfigDir({ UNIKIT_GLOBAL_DIR: '~/x' }) === path.join(os.homedir(), 'x'));
  check('GC-u1', 'an empty value falls back to ~/.unikit', resolveGlobalConfigDir({ UNIKIT_GLOBAL_DIR: '  ' }) === path.join(os.homedir(), '.unikit'));
  check('GC-u1', 'no value: ~/.unikit', resolveGlobalConfigDir({}) === path.join(os.homedir(), '.unikit'));

  // GC-u2…GC-u4: the merge rule
  const merged = { project: layer('project', 'language:\n  ui: ru\nlist: [a, b]\nn: 1\nbase:\n'), global: layer('global', 'language:\n  artifacts: en\nlist: [c]\nn: 2\nbase: main\nonly_global: g\n') };
  const lang = resolveValue(merged, ['language']);
  check('GC-u2', 'mappings merge deeply', lang.source === 'merged' && lang.value.ui === 'ru' && lang.value.artifacts === 'en', JSON.stringify(lang));
  const list = resolveValue(merged, ['list']);
  check('GC-u3', 'a list of the project replaces the global one', list.source === 'project' && JSON.stringify(list.value) === '["a","b"]');
  check('GC-u3', 'a scalar of the project wins', resolveValue(merged, ['n']).value === 1);
  const base = resolveValue(merged, ['base']);
  check('GC-u3', 'an explicit null of the project is the project value', base.value === null && base.source === 'project', JSON.stringify(base));
  const onlyProject = resolveValue(merged, ['only_global'], 'project');
  check('GC-u4', '--project reads one layer', onlyProject.source === 'unset' && onlyProject.value === null);
  const onlyGlobal = resolveValue(merged, ['only_global'], 'global');
  check('GC-u4', '--global reads one layer', onlyGlobal.source === 'global' && onlyGlobal.value === 'g');
  check('GC-u4', 'outside a project: global', resolveValue({ project: null, global: merged.global }, ['n']).source === 'global');
  check('GC-u4', 'nowhere: unset', resolveValue(merged, ['nope']).source === 'unset');

  // GC-u5: a broken global file is ignored with one WARN line
  const brokenPath = path.join(tmp, 'broken.yaml');
  fs.writeFileSync(brokenPath, 'a: [\n');
  const broken = await readConfigLayer('global', brokenPath);
  check('GC-u5', 'a broken file carries an error and no data', broken.error !== null && broken.data === null);
  const withBroken = { project: layer('project', 'a: 1\n'), global: broken };
  check('GC-u5', 'the value comes from the remaining layer', resolveValue(withBroken, ['a']).source === 'project');
  const warned = [];
  const originalWarn = console.warn;
  console.warn = (line) => warned.push(String(line));
  reportIgnoredLayers(withBroken);
  console.warn = originalWarn;
  check('GC-u5', 'one WARN line for the broken file', warned.length === 1 && warned[0].includes('is not valid YAML'), JSON.stringify(warned));
  const missing = await readConfigLayer('global', path.join(tmp, 'absent.yaml'));
  check('GC-u5', 'a missing file is not an error', !missing.exists && missing.error === null && missing.data === null);

  // GC-u6: the root must be a mapping
  check('GC-u6', 'a list root is refused', parseConfigText('- a\n').error === 'root is not a mapping');
  check('GC-u6', 'an empty file is an empty mapping', JSON.stringify(parseConfigText('').data) === '{}');

  // GC-u7: one line changes, the alignment before the comment stays
  const maxLevel = setValueInText(PROJECT, ['git', 'pull_requests', 'max_level'], 'merge');
  const diff7 = changedLines(PROJECT, maxLevel);
  check('GC-u7', 'exactly one line changes', diff7.length === 1, JSON.stringify(diff7));
  check('GC-u7', 'the line keeps its comment and spacing', diff7[0]?.after === '    max_level: merge   # remind | create | merge', JSON.stringify(diff7[0]));

  // GC-u8: writing the current value of every leaf gives the same text byte for byte
  const leaves = [];
  const walk = (value, prefix) => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value)) walk(child, [...prefix, key]);
    } else leaves.push([prefix, value]);
  };
  walk(YAML.parse(PROJECT), []);
  const drifted = leaves.filter(([segments, value]) => setValueInText(PROJECT, segments, value) !== PROJECT).map(([s]) => s.join('.'));
  check('GC-u8', `the same value is a no-op for all ${leaves.length} leaves`, leaves.length === 36 && drifted.length === 0, `${leaves.length} leaves, drifted: ${drifted.join(', ')}`);

  // GC-u9: a new section at the end of the file
  const ext = setValueInText(PROJECT, ['extensions', 'unikit-game-studio-tools', 'promo', 'models_dir'], 'D:/models');
  check('GC-u9', 'the original text is a prefix', ext.startsWith(PROJECT));
  check('GC-u9', 'the new lines', ext.slice(PROJECT.length) === 'extensions:\n  unikit-game-studio-tools:\n    promo:\n      models_dir: D:/models\n', JSON.stringify(ext.slice(PROJECT.length)));
  check('GC-u9', 'the value reads back', YAML.parse(ext).extensions['unikit-game-studio-tools'].promo.models_dir === 'D:/models');

  // GC-u10: a new key of an existing section goes right after its last value
  const newKey = lines(setValueInText(PROJECT, ['git', 'new_key'], true));
  const maxIndex = newKey.findIndex(line => line.startsWith('    max_level: '));
  check('GC-u10', 'the new key follows max_level', newKey[maxIndex + 1] === '  new_key: true', JSON.stringify(newKey.slice(maxIndex, maxIndex + 3)));
  check('GC-u10', 'one line is added', newKey.length === lines(PROJECT).length + 1);

  // GC-u11: unset removes one line
  const unset = unsetValueInText(PROJECT, ['testing', 'run', 'full_run_threshold_percent']);
  check('GC-u11', 'removed', unset.removed && lines(unset.text).length === lines(PROJECT).length - 1);
  const unsetData = YAML.parse(unset.text);
  check('GC-u11', 'the sibling stays', unsetData.testing.run.use_affected_modules === false && !('full_run_threshold_percent' in unsetData.testing.run));
  check('GC-u11', 'an absent key is not removed', unsetValueInText(PROJECT, ['testing', 'nope']).removed === false);
  const pruned = unsetValueInText('a:\n  b: 1\nc: 2\n', ['a', 'b']);
  check('GC-u11', 'a section left empty goes too', pruned.text === 'c: 2\n', JSON.stringify(pruned.text));

  // GC-u12 / GC-u13: refusals
  check('GC-u12', 'a scalar in the way: not-a-mapping', throwsCode(() => setValueInText('git: true\n', ['git', 'enabled'], true), 'not-a-mapping'));
  check('GC-u12', 'a section as a value: section', throwsCode(() => setValueInText(PROJECT, ['git'], 'x'), 'section'));
  check('GC-u13', 'a flow mapping: flow-style', throwsCode(() => setValueInText('git: {enabled: true}\n', ['git', 'enabled'], false), 'flow-style'));
  check('GC-u13', 'a broken text: parse', throwsCode(() => setValueInText('a: [\n', ['a'], 'x'), 'parse'));

  // GC-u14: \r\n stays \r\n
  const crlf = 'a:\r\n  b: 1\r\nc: 2\r\n';
  const crlfInsert = setValueInText(crlf, ['a', 'd'], 'x');
  check('GC-u14', 'inserted lines use \\r\\n', crlfInsert === 'a:\r\n  b: 1\r\n  d: x\r\nc: 2\r\n', JSON.stringify(crlfInsert));
  check('GC-u14', 'a replacement keeps the line breaks', setValueInText(crlf, ['c'], 3) === 'a:\r\n  b: 1\r\nc: 3\r\n');

  // GC-u15: a key with @ and /
  const scoped = setValueInText('', ['extensions', '@scope/ext', 'k'], 'v');
  check('GC-u15', 'the segment is quoted', scoped.includes('  "@scope/ext":'), JSON.stringify(scoped));
  const scopedAgain = setValueInText(scoped, ['extensions', '@scope/ext', 'k'], 'w');
  check('GC-u15', 'a second write finds the same pair', changedLines(scoped, scopedAgain).length === 1 && YAML.parse(scopedAgain).extensions['@scope/ext'].k === 'w');

  // GC-u16: quoting and one line
  const quoted = setValueInText('k: a\n', ['k'], '123');
  check('GC-u16', "a string '123' is quoted and reads as a string", YAML.parse(quoted).k === '123', JSON.stringify(quoted));
  check('GC-u16', 'a value with a line break: verify', throwsCode(() => setValueInText('k: a\n', ['k'], 'a\nb'), 'verify'));
  const emptyValue = setValueInText('k:   # note\n', ['k'], 'v');
  check('GC-u16', 'an empty value is filled after the colon, the comment stays', emptyValue === 'k: v   # note\n', JSON.stringify(emptyValue));

  // GC-u17: the atomic write creates the folder and leaves no temporary file
  const target = path.join(tmp, 'deep', 'er', 'config.yaml');
  await writeConfigTextAtomic(target, 'a: 1\n');
  check('GC-u17', 'the file is written', fs.readFileSync(target, 'utf8') === 'a: 1\n');
  check('GC-u17', 'no temporary file is left', fs.readdirSync(path.dirname(target)).every(name => !name.endsWith('.tmp')));

  // GC-u18: the framework catalog from the template
  const catalog = await loadFrameworkCatalog();
  const byKey = Object.fromEntries(catalog.map(entry => [entry.key, entry]));
  check('GC-u18', '36 framework keys', catalog.length === 36, String(catalog.length));
  check('GC-u18', 'git.enabled is bool', byKey['git.enabled']?.type === 'bool');
  check('GC-u18', 'max_level is an enum', byKey['git.pull_requests.max_level']?.type === 'enum' && byKey['git.pull_requests.max_level'].values.join() === 'remind,create,merge');
  check('GC-u18', 'checkpoints.ultra is an enum', byKey['testing.plan.checkpoints.ultra']?.values?.join() === 'task,phase,plan');
  check('GC-u18', 'language.ui is a string', byKey['language.ui']?.type === 'string');
  check('GC-u18', 'full_run_threshold_percent is a number', byKey['testing.run.full_run_threshold_percent']?.type === 'number');
  check('GC-u18', 'create_branches is bool', byKey['git.create_branches']?.type === 'bool');
  check('GC-u18', 'every entry is framework', catalog.every(entry => entry.origin === 'framework'));

  // GC-u19: keys
  const ambiguous = parseConfigKey('extensions.my.x', ['my.ext']);
  check('GC-u19', 'a key of a dotted extension is ambiguous', !ambiguous.ok && ambiguous.error.includes('ambiguous'));
  const scopedKey = parseConfigKey('extensions.@scope/ext.k', ['@scope/ext']);
  check('GC-u19', '@scope/ext splits', scopedKey.ok && JSON.stringify(scopedKey.segments) === '["extensions","@scope/ext","k"]');
  check('GC-u19', 'a..b is invalid', !parseConfigKey('a..b', []).ok && !parseConfigKey('.a', []).ok && !parseConfigKey('', []).ok);

  // GC-u20: values
  const boolEntry = { key: 'b', type: 'bool', origin: 'framework' };
  const numberEntry = { key: 'n', type: 'number', origin: 'framework' };
  const enumEntry = { key: 'e', type: 'enum', values: ['remind', 'create', 'merge'], origin: 'framework' };
  check('GC-u20', "bool 'yes' is refused", !parseCliValue('yes', boolEntry).ok);
  check('GC-u20', "bool 'true' is true", parseCliValue('true', boolEntry).value === true);
  check('GC-u20', "number '30' is 30", parseCliValue('30', numberEntry).value === 30);
  check('GC-u20', "number 'abc' is refused", !parseCliValue('abc', numberEntry).ok);
  check('GC-u20', "enum 'merge' is accepted", parseCliValue('merge', enumEntry).ok);
  const badEnum = parseCliValue('x', enumEntry);
  check('GC-u20', 'a wrong enum value lists the values', !badEnum.ok && badEnum.error.includes('remind, create, merge'));
  check('GC-u20', 'an undeclared key takes a string', parseCliValue('D:/models', null).value === 'D:/models');

  // GC-u22: unset never takes the comments that follow the key or a pruned section
  const commentLines = (text) => text.split('\n').filter(line => line.trim().startsWith('#'));
  const prPruned = unsetValueInText(unsetValueInText(PROJECT, ['git', 'pull_requests', 'checkpoints']).text, ['git', 'pull_requests', 'max_level']).text;
  check('GC-u22', 'the banner after a pruned section stays', prPruned.includes('# Subagent Settings'));
  check('GC-u22', 'every comment line stays', JSON.stringify(commentLines(prPruned)) === JSON.stringify(commentLines(PROJECT)));
  check('GC-u22', 'three lines go: two keys and the emptied section', lines(prPruned).length === lines(PROJECT).length - 3, String(lines(PROJECT).length - lines(prPruned).length));
  let checkpoints = PROJECT;
  let checkpointsError = '';
  try {
    for (const key of ['ultra', 'full', 'fast']) checkpoints = unsetValueInText(checkpoints, ['testing', 'plan', 'checkpoints', key]).text;
  } catch (error) { checkpointsError = error.message; }
  check('GC-u22', 'all three checkpoints unset without a refusal', checkpointsError === '', checkpointsError);
  check('GC-u22', 'the next section of testing stays', checkpoints.includes('\n  run:\n') && commentLines(checkpoints).length === commentLines(PROJECT).length);
  const emptyLeaf = PROJECT.replace('      executor: inherit\n\n    # Codex CLI.', '      executor:\n\n    # Codex CLI.');
  let emptyLeafResult = '';
  try { emptyLeafResult = unsetValueInText(emptyLeaf, ['subagents', 'model', 'claude', 'executor']).text; } catch (error) { emptyLeafResult = `ERROR ${error.message}`; }
  check('GC-u22', 'an empty leaf goes alone; the comment and the next key stay', emptyLeaf !== PROJECT
    && changedLines(emptyLeaf, emptyLeafResult).length > 0 && lines(emptyLeafResult).length === lines(emptyLeaf).length - 1
    && YAML.parse(emptyLeafResult).subagents.model.codex.reader === 'inherit', emptyLeafResult.slice(0, 60));

  // GC-u23: a new key of a section whose last value is empty goes right under that value
  const emptyLast = attempt(() => setValueInText('a:\n  x: 1\n  y:\n\n# banner\nb: 2\n', ['a', 'z'], 3));
  check('GC-u23', 'inserted before the banner', emptyLast === 'a:\n  x: 1\n  y:\n  z: 3\n\n# banner\nb: 2\n', JSON.stringify(emptyLast));

  // GC-u24: a byte order mark is not a column
  const bom = attempt(() => setValueInText('\uFEFFa: 1\n', ['b'], 2));
  check('GC-u24', 'a top-level key after a BOM starts at column 0', bom === '\uFEFFa: 1\nb: 2\n', JSON.stringify(bom));

  // GC-u25: a value of the project at an ancestor hides the global keys below it
  const shadow = { project: layer('project', 'git: "off"\nnul:\n'), global: layer('global', 'git:\n  a: 1\nnul:\n  b: 1\n') };
  check('GC-u25', 'a scalar of the project hides the global section', resolveValue(shadow, ['git', 'a']).source === 'unset', JSON.stringify(resolveValue(shadow, ['git', 'a'])));
  check('GC-u25', 'an explicit null of the project hides it too', resolveValue(shadow, ['nul', 'b']).source === 'unset');
  check('GC-u25', 'the section itself answers the project', resolveValue(shadow, ['git']).value === 'off');

  // GC-u26: key segments that YAML would read as another type are quoted; __proto__ is refused
  const typedKeys = attempt(() => setValueInText('', ['ext', 'null', '1e3'], 'v'));
  const typedData = typedKeys.startsWith('ERROR') ? null : YAML.parse(typedKeys);
  check('GC-u26', 'null and 1e3 stay string keys', typedData?.ext?.null?.['1e3'] === 'v', JSON.stringify(typedKeys));
  check('GC-u26', '__proto__ is not a key', !parseConfigKey('a.__proto__.b', []).ok);

  // GC-u27: a block scalar is replaced as a whole value
  const block = attempt(() => setValueInText('k: |\n  line\nz: 1\n', ['k'], 'v'));
  check('GC-u27', 'a block scalar is replaced', block === 'k: v\nz: 1\n', JSON.stringify(block));

  // GC-u28: unset of a section is refused like set
  check('GC-u28', 'unset of a section: section', throwsCode(() => unsetValueInText(PROJECT, ['git', 'pull_requests']), 'section'));

  // GC-u29: an undeclared value keeps the YAML type of its text
  check('GC-u29', "'true' is true", parseCliValue('true', null).value === true);
  check('GC-u29', "'30' is 30", parseCliValue('30', { key: 'x', type: 'untyped', origin: 'file' }).value === 30);
  check('GC-u29', 'a path stays a string', parseCliValue('D:/models', null).value === 'D:/models');

  // GC-u30: the ambiguity of a dotted extension name is the keys that can address it
  check('GC-u30', 'a key of my is fine next to my.ext', parseConfigKey('extensions.my.k', ['my.ext', 'my']).ok);
  check('GC-u30', 'a key under my.ext is ambiguous', !parseConfigKey('extensions.my.ext.k', ['my.ext', 'my']).ok);
  check('GC-u30', 'without my installed, extensions.my.x stays ambiguous', !parseConfigKey('extensions.my.x', ['my.ext']).ok);

  // GC-u31: a write that cannot happen is a ConfigWriteError, not a raw exception
  const blocker = path.join(tmp, 'a-file');
  fs.writeFileSync(blocker, 'x');
  let writeError = null;
  try { await writeConfigTextAtomic(path.join(blocker, 'config.yaml'), 'a: 1\n'); } catch (error) { writeError = error; }
  check('GC-u31', 'a write into a file path fails with ConfigWriteError', writeError instanceof (yamlEdit.ConfigWriteError ?? class {}), String(writeError));

  // GC-u32: a settings file that exists but cannot be read is not "missing" — a write that took it for missing
  // would replace it with the header and one key. A folder at the file path fails the read on every platform.
  const unreadablePath = path.join(tmp, 'unreadable.yaml');
  fs.mkdirSync(unreadablePath);
  const unreadable = await readConfigLayer('global', unreadablePath);
  check('GC-u32', 'an unreadable file exists and carries an error, no text and no data',
    unreadable.exists && unreadable.error !== null && unreadable.text === null && unreadable.data === null, JSON.stringify(unreadable));
  const warnedUnreadable = [];
  const warnBefore = console.warn;
  console.warn = (line) => warnedUnreadable.push(String(line));
  reportIgnoredLayers({ project: null, global: unreadable });
  console.warn = warnBefore;
  check('GC-u32', 'one WARN says the file cannot be read', warnedUnreadable.length === 1 && warnedUnreadable[0].includes('cannot be read'), JSON.stringify(warnedUnreadable));

  // GC-u21: the two folder variables
  const rendered = processTemplate('a {{unikit_project_dir}} b {{unikit_global_dir}}', buildTemplateVars(getAgentConfig('claude')));
  check('GC-u21', 'both folders substitute literally', rendered === 'a .unikit b ~/.unikit', rendered);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (failures.length > 0) {
  for (const failure of failures) console.log(`FAIL ${failure}`);
  console.log(`config-layers: ${failures.length} failed, ${passed} passed`);
  process.exit(1);
}
console.log(`config-layers: ${passed} checks passed (GC-u1…GC-u32)`);
