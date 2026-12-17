// Engine files of a skill (ADR-0001): unit tests of the overlay plan (EF-u1…EF-u11), the clean skill
// install with the overlay (EF-i1…EF-i5), the guard on the skill folder name (EF-i6, EF-i7), an
// unreadable planned file (EF-i8) and the guards over the engine files of the base skills
// (EF-1…EF-4, EB-1). Consumed from scripts/test-skills.sh Part 7f12. Imports the compiled build.
// Package skills are read, never edited: suites run in parallel and no suite edits a tracked file.

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import fsSync from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const load = rel => import(pathToFileURL(path.join(DIST, rel)).href);

const { planEngineOverlay, warnMissingEngineFiles } = await load('core/engine-files.js');
const { getEngineParent, isKnownEngineId, getAllEngineIds } = await load('core/engines.js');

let passed = 0;
let failed = 0;

function fail(name, detail) {
    failed++;
    console.error(`FAIL [${name}] ${detail}`);
}

function pass(name) {
    passed++;
    console.log(`PASS [${name}]`);
}

function assertEq(name, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) pass(name);
    else fail(name, `\n  expected: ${e}\n  actual:   ${a}`);
}

function assertTrue(name, value, detail = '') {
    if (value) pass(name);
    else fail(name, detail || 'expected true');
}

async function writeTree(root, files) {
    for (const [rel, content] of Object.entries(files)) {
        const abs = path.join(root, ...rel.split('/'));
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content);
    }
}

async function exists(p) {
    try { await fs.access(p); return true; } catch { return false; }
}

const posix = p => p.split(path.sep).join('/');
const byRel = (plan, rel) => plan.files.find(f => f.rel === rel);
const relsOf = plan => plan.files.map(f => f.rel);

async function captureWarn(fn) {
    const lines = [];
    const original = console.warn;
    console.warn = (...args) => { lines.push(args.join(' ')); };
    try { await fn(); } finally { console.warn = original; }
    return lines;
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unikit-ef-'));
let tmpCounter = 0;
async function tmpDir(prefix) {
    const dir = path.join(tmpRoot, `${prefix}-${++tmpCounter}`);
    await fs.mkdir(dir, { recursive: true });
    return dir;
}

try {
    // EF-u1 engine parent and known ids
    assertEq('EF-u1 parent of godot-net', getEngineParent('godot-net'), 'godot');
    assertEq('EF-u1 parent of godot', getEngineParent('godot'), null);
    assertEq('EF-u1 parent of an unknown id', getEngineParent('bevy'), null);
    assertEq('EF-u1 known ids are exact', [isKnownEngineId('unity'), isKnownEngineId('Unity'), isKnownEngineId('bevy')], [true, false, false]);

    // The promo fixture of the research (success signal 1).
    const promo = await tmpDir('promo');
    await writeTree(promo, {
        'SKILL.md': '---\nname: promo\ndescription: d\n---\nbody\n',
        'references/scene-read.md': 'neutral\n',
        'engines/unity/references/capture.md': 'unity capture\n',
        'engines/unity/templates/PromoRecorder.cs': 'class PromoRecorder {}\n',
        'engines/godot/references/capture.md': 'godot capture\n',
        'engines/unreal-engine-5/references/capture.md': 'ue5 capture\n',
    });

    // EF-u2 own engine
    {
        const plan = await planEngineOverlay(promo, 'unity');
        const cap = byRel(plan, 'references/capture.md');
        assertTrue('EF-u2 capture from engines/unity', cap && cap.origin === 'engine' && posix(cap.source).endsWith('engines/unity/references/capture.md'), JSON.stringify(cap));
        assertTrue('EF-u2 PromoRecorder.cs planned', byRel(plan, 'templates/PromoRecorder.cs')?.origin === 'engine');
        assertTrue('EF-u2 no SKILL.md and no engines/ path', !relsOf(plan).some(r => r === 'SKILL.md' || r.startsWith('engines/')), JSON.stringify(relsOf(plan)));
        assertEq('EF-u2 neutral reference kept', byRel(plan, 'references/scene-read.md')?.origin, 'neutral');
        assertEq('EF-u2 nothing missing', plan.missing, []);
        assertTrue('EF-u2 declares engine files', plan.declaresEngineFiles === true);
    }

    // EF-u3 inheritance godot-net → godot, gap reported
    {
        const plan = await planEngineOverlay(promo, 'godot-net');
        const cap = byRel(plan, 'references/capture.md');
        assertTrue('EF-u3 capture inherited from godot', cap && cap.origin === 'parent' && posix(cap.source).endsWith('engines/godot/references/capture.md'), JSON.stringify(cap));
        assertEq('EF-u3 PromoRecorder.cs missing', plan.missing, ['templates/PromoRecorder.cs']);
    }

    // EF-u4 own godot-net file overrides the parent, path by path
    {
        const dir = await tmpDir('own-net');
        await writeTree(dir, {
            'SKILL.md': 'x\n',
            'engines/godot/references/capture.md': 'godot\n',
            'engines/godot/references/other.md': 'godot other\n',
            'engines/godot-net/references/capture.md': 'godot-net\n',
        });
        const plan = await planEngineOverlay(dir, 'godot-net');
        assertEq('EF-u4 own file wins', byRel(plan, 'references/capture.md')?.origin, 'engine');
        assertEq('EF-u4 other path still inherited', byRel(plan, 'references/other.md')?.origin, 'parent');
    }

    // EF-u5 neutral fallback
    {
        const dir = await tmpDir('neutral-fallback');
        await writeTree(dir, {
            'SKILL.md': 'x\n',
            'references/capture.md': 'neutral\n',
            'engines/unity/references/capture.md': 'unity\n',
        });
        const plan = await planEngineOverlay(dir, 'unreal-engine-5');
        assertEq('EF-u5 neutral taken on unreal-engine-5', byRel(plan, 'references/capture.md')?.origin, 'neutral');
        assertEq('EF-u5 nothing missing', plan.missing, []);
    }

    // EF-u6 skill without engines/
    {
        const dir = await tmpDir('plain');
        await writeTree(dir, { 'SKILL.md': 'x\n', 'references/a.md': 'a\n', 'scripts/run.py': 'print(1)\n' });
        const plan = await planEngineOverlay(dir, 'unity');
        assertEq('EF-u6 every neutral file planned', relsOf(plan), ['references/a.md', 'scripts/run.py']);
        assertEq('EF-u6 lists empty', [plan.missing, plan.unknownEngineDirs, plan.forbiddenSkillMd], [[], [], []]);
        assertTrue('EF-u6 declares no engine files', plan.declaresEngineFiles === false);
    }

    // EF-u7 unknown engine folders
    {
        const dir = await tmpDir('unknown');
        await writeTree(dir, { 'SKILL.md': 'x\n', 'engines/bevy/x.md': 'b\n', 'engines/untiy/x.md': 't\n' });
        const plan = await planEngineOverlay(dir, 'unity');
        assertEq('EF-u7 unknown dirs', plan.unknownEngineDirs, ['bevy', 'untiy']);
        assertEq('EF-u7 their files not planned', relsOf(plan), []);
        assertTrue('EF-u7 only unknown dirs declare nothing', plan.declaresEngineFiles === false);
    }

    // EF-u8 forbidden engines/<id>/SKILL.md
    {
        const dir = await tmpDir('forbidden');
        await writeTree(dir, { 'SKILL.md': 'x\n', 'engines/unity/SKILL.md': 's\n', 'engines/unity/references/SKILL.md': 'deep\n' });
        const plan = await planEngineOverlay(dir, 'unity');
        assertEq('EF-u8 forbidden SKILL.md', plan.forbiddenSkillMd, ['engines/unity/SKILL.md']);
        assertEq('EF-u8 a deeper SKILL.md is an ordinary path', relsOf(plan), ['references/SKILL.md']);
    }

    // EF-u9 replacement falls back to the engine files of the base
    {
        const base = await tmpDir('base');
        await writeTree(base, {
            'SKILL.md': 'base\n',
            'references/base-neutral.md': 'never taken\n',
            'engines/unity/references/ENGINE_RULES.md': 'unity rules\n',
            'engines/godot/references/ENGINE_RULES.md': 'godot rules\n',
        });
        const repl = await tmpDir('repl');
        await writeTree(repl, { 'SKILL.md': 'repl\n', 'references/own.md': 'own\n' });
        const onUnity = await planEngineOverlay(repl, 'unity', { fallbackDir: base });
        assertEq('EF-u9 base engine file on unity', byRel(onUnity, 'references/ENGINE_RULES.md')?.origin, 'base-engine');
        assertTrue('EF-u9 neutral file of the base not taken', !byRel(onUnity, 'references/base-neutral.md'));
        const onNet = await planEngineOverlay(repl, 'godot-net', { fallbackDir: base });
        assertEq('EF-u9 base parent file on godot-net', byRel(onNet, 'references/ENGINE_RULES.md')?.origin, 'base-parent');
        const onUe = await planEngineOverlay(repl, 'unreal-engine-5', { fallbackDir: base });
        assertTrue('EF-u9 base gap skipped silently', !byRel(onUe, 'references/ENGINE_RULES.md') && onUe.missing.length === 0);

        const replOwn = await tmpDir('repl-own');
        await writeTree(replOwn, { 'SKILL.md': 'repl\n', 'engines/godot/references/ENGINE_RULES.md': 'repl godot\n' });
        const own = await planEngineOverlay(replOwn, 'unity', { fallbackDir: base });
        assertEq('EF-u9 own engines/ path missing on unity', own.missing, ['references/ENGINE_RULES.md']);
        assertTrue('EF-u9 base file not taken for a path the replacement declared', !byRel(own, 'references/ENGINE_RULES.md'));
    }

    // Determinism: two calls give the same JSON.
    {
        const a = await planEngineOverlay(promo, 'godot-net');
        const b = await planEngineOverlay(promo, 'godot-net');
        assertEq('EF-u plan is deterministic', JSON.stringify(a), JSON.stringify(b));
    }

    // EF-u10 one WARN line per skill per process
    {
        const lines = await captureWarn(() => {
            warnMissingEngineFiles('x', 'godot-net', ['templates/PromoRecorder.cs']);
            warnMissingEngineFiles('x', 'godot-net', ['templates/PromoRecorder.cs']);
            warnMissingEngineFiles('y', 'godot-net', []);
        });
        assertEq('EF-u10 one line', lines, ['[WARN][engine-files] x: no templates/PromoRecorder.cs for godot-net']);
    }

    try { await runInstallCases(); } catch (error) { fail('EF-i', error instanceof Error ? error.message : String(error)); }
    try { await runSourceGuards(); } catch (error) { fail('EF-guards', error instanceof Error ? error.message : String(error)); }
} finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
}

// EF-u11, EF-i1…EF-i5 — the hash and the installer (tasks 4 and 6).
async function runInstallCases() {
    let skillsMod = null;
    let hashing = null;
    let agents = null;
    try {
        skillsMod = await load('core/installer/skills.js');
        hashing = await load('core/installer/hashing.js');
        agents = await load('core/agents.js');
    } catch (error) {
        fail('EF-i', `cannot import the installer: ${error.message}`);
        return;
    }
    const { installSkillWithTransformer } = skillsMod;
    const { getAgentConfig } = agents;

    // EF-u11 an edit of an engine variant changes the source hash
    {
        const dir = await tmpDir('hash');
        await writeTree(dir, { 'SKILL.md': '---\nname: h\ndescription: d\n---\nx\n', 'engines/unity/a.md': 'u\n', 'engines/godot/a.md': 'g\n', 'n.md': 'n\n' });
        const sel = { mcp: {}, bridges: {} };
        const h1 = await hashing.computeSourceHashWithTemplate(dir, 'unity', 'x', 'claude', sel);
        const h1b = await hashing.computeSourceHashWithTemplate(dir, 'unity', 'x', 'claude', sel);
        await fs.writeFile(path.join(dir, 'engines', 'godot', 'a.md'), 'g2\n');
        const h2 = await hashing.computeSourceHashWithTemplate(dir, 'unity', 'x', 'claude', sel);
        await fs.writeFile(path.join(dir, 'n.md'), 'n2\n');
        const h3 = await hashing.computeSourceHashWithTemplate(dir, 'unity', 'x', 'claude', sel);
        assertTrue('EF-u11 same input, same hash', h1 === h1b, `${h1} vs ${h1b}`);
        assertTrue('EF-u11 engine variant edit changes the hash', h1 !== h2);
        assertTrue('EF-u11 neutral edit changes the hash', h2 !== h3);
    }

    const fixture = await tmpDir('fixture');
    const skillSrc = path.join(fixture, 'eftest');
    await writeTree(skillSrc, {
        'SKILL.md': [
            '---', 'name: eftest', 'description: engine files fixture', '---',
            '# eftest', '',
            '<!-- unikit:engines unity -->', 'Unity block line', '<!-- unikit:engines-end -->',
            '<!-- unikit:engines !unity -->', 'Not unity block line', '<!-- unikit:engines-end -->',
            'Common line', '',
        ].join('\n'),
        'engines/unity/references/capture.md': 'Capture for {{engine_name}}. Then run /unikit-plan.\n',
        'engines/godot/references/capture.md': 'Godot capture for {{engine_name}}.\n',
        'engines/unity/templates/PromoRecorder.cs': 'class PromoRecorder { /* {{engine_name}} stays literal */ }\n',
    });
    const project = await tmpDir('project');
    const claude = getAgentConfig('claude');
    const install = (src, name, agent, engine, options) =>
        installSkillWithTransformer(src, name, project, agent.skillsDir, agent.id, agent, engine, null, options);
    const dir = path.join(project, claude.skillsDir, 'eftest');

    // EF-i1 install on unity
    {
        await install(skillSrc, 'eftest', claude, 'unity');
        const skillMd = await fs.readFile(path.join(dir, 'SKILL.md'), 'utf8');
        const capture = await fs.readFile(path.join(dir, 'references', 'capture.md'), 'utf8');
        const rec = await fs.readFile(path.join(dir, 'templates', 'PromoRecorder.cs'), 'utf8');
        const recSrc = await fs.readFile(path.join(skillSrc, 'engines', 'unity', 'templates', 'PromoRecorder.cs'), 'utf8');
        assertTrue('EF-i1 engine file substituted', capture.includes('Capture for Unity.'), capture);
        assertTrue('EF-i1 non-md copied byte for byte', rec === recSrc, rec);
        assertTrue('EF-i1 no engines/ folder installed', !(await exists(path.join(dir, 'engines'))));
        assertTrue('EF-i1 SKILL.md keeps the unity block only', skillMd.includes('Unity block line') && !skillMd.includes('Not unity block line') && !skillMd.includes('unikit:engines'), skillMd);
    }

    // EF-i2 reinstall on godot into the same folder: a clean folder
    {
        const lines = await captureWarn(() => install(skillSrc, 'eftest', claude, 'godot'));
        const capture = await fs.readFile(path.join(dir, 'references', 'capture.md'), 'utf8');
        assertTrue('EF-i2 PromoRecorder.cs removed', !(await exists(path.join(dir, 'templates', 'PromoRecorder.cs'))));
        assertTrue('EF-i2 capture is the godot text', capture.includes('Godot capture for Godot 4.'), capture);
        assertEq('EF-i2 one WARN line for the gap on godot', lines.filter(l => l.includes('[WARN][engine-files]')),
            ['[WARN][engine-files] eftest: no templates/PromoRecorder.cs for godot']);
    }

    // EF-i3 godot-net inherits, one WARN for the gap — once per skill per process
    {
        const netDir = path.join(project, claude.skillsDir, 'eftest-net');
        const lines = await captureWarn(() => install(skillSrc, 'eftest-net', claude, 'godot-net'));
        const capture = await fs.readFile(path.join(netDir, 'references', 'capture.md'), 'utf8');
        assertTrue('EF-i3 capture inherited from godot', capture.startsWith('Godot capture for'), capture);
        const warns = lines.filter(l => l.includes('[WARN][engine-files]'));
        assertEq('EF-i3 one WARN line', warns, ['[WARN][engine-files] eftest-net: no templates/PromoRecorder.cs for godot-net']);
        const again = await captureWarn(() => install(skillSrc, 'eftest-net', getAgentConfig('cursor'), 'godot-net'));
        assertEq('EF-i3 no second line for another agent', again.filter(l => l.includes('[WARN][engine-files]')), []);
    }

    // EF-i4 codex rewrites invocations in an engine file
    {
        const codex = getAgentConfig('codex');
        await install(skillSrc, 'eftest', codex, 'unity');
        const codexCapture = path.join(project, codex.skillsDir, 'eftest', 'references', 'capture.md');
        const text = await fs.readFile(codexCapture, 'utf8');
        assertTrue('EF-i4 /unikit-plan rewritten to $unikit-plan', text.includes('$unikit-plan') && !text.includes('/unikit-plan'), text);
    }

    // EF-i5 a replacement of unikit-plan gets the engine files of the package base skill
    {
        const baseDir = path.join(ROOT, 'skills', 'unikit-plan');
        const baseUnity = path.join(baseDir, 'engines', 'unity', 'references', 'ENGINE_RULES.md');
        if (!(await exists(baseUnity))) {
            fail('EF-i5', `${posix(path.relative(ROOT, baseUnity))} does not exist`);
        } else {
            const repl = path.join(fixture, 'my-plan');
            await writeTree(repl, { 'SKILL.md': '---\nname: my-plan\ndescription: replacement\n---\nreplacement body\n', 'references/notes.md': 'notes\n' });
            await install(repl, 'unikit-plan', claude, 'unity', { engineFallbackDir: baseDir });
            const installed = path.join(project, claude.skillsDir, 'unikit-plan', 'references', 'ENGINE_RULES.md');
            const text = await fs.readFile(installed, 'utf8').catch(() => '');
            const firstLine = (await fs.readFile(baseUnity, 'utf8')).split('\n')[0];
            assertTrue('EF-i5 ENGINE_RULES.md from the base on unity', text.startsWith(firstLine) && text.includes('Unity'), text.slice(0, 200));
            assertTrue('EF-i5 own reference kept', await exists(path.join(project, claude.skillsDir, 'unikit-plan', 'references', 'notes.md')));
        }
    }

    // EF-i6 / EF-i7 a skill folder name that is not one folder name is refused before anything is
    // removed: the install empties `<skillsDir>/<name>` first (DEC-009), and `""` / `"."` name the
    // skills folder itself, `".."` the agent's config folder (with settings.json in it).
    const badNames = ['', '.', '..', '../x', 'a/b', 'a\\b'];
    const guarded = await tmpDir('guard');
    const settingsFile = path.join(guarded, claude.configDir, 'settings.json');
    const siblingSkill = path.join(guarded, claude.skillsDir, 'unikit-implement', 'SKILL.md');
    const seedGuarded = async () => {
        await fs.mkdir(path.dirname(siblingSkill), { recursive: true });
        await fs.writeFile(settingsFile, '{"user":"settings"}\n');
        await fs.writeFile(siblingSkill, 'sibling\n');
    };
    const guardedKept = async () => await exists(settingsFile) && await exists(siblingSkill);
    for (const name of badNames) {
        await seedGuarded();
        let error = null;
        try {
            await installSkillWithTransformer(skillSrc, name, guarded, claude.skillsDir, claude.id, claude, 'unity', null);
        } catch (e) {
            error = e;
        }
        assertTrue(`EF-i6 install of ${JSON.stringify(name)} refused`, error !== null && error.message.includes(JSON.stringify(name)), error ? error.message : 'installed without an error');
        assertTrue(`EF-i6 install of ${JSON.stringify(name)} left settings.json and the other skills`, await guardedKept());
    }
    {
        await seedGuarded();
        const agent = { id: claude.id, skillsDir: claude.skillsDir, subagentsDir: claude.subagentsDir ?? '', installedSkills: [], installedSubagents: [] };
        let removed = null;
        const lines = await captureWarn(async () => { removed = await skillsMod.removeSkillsByName(guarded, agent, badNames); });
        assertEq('EF-i7 removal of bad names removes nothing', removed, []);
        assertTrue('EF-i7 removal left settings.json and the other skills', await guardedKept());
        assertEq('EF-i7 one WARN line per refused name', lines.filter(l => l.includes('is not one folder name')).length, badNames.length);

        // The extension removal has its own copy of the loop (installer/extensions.ts).
        await seedGuarded();
        const { removeExtensionSkills } = await load('core/installer/extensions.js');
        let extRemoved = null;
        const extLines = await captureWarn(async () => { extRemoved = await removeExtensionSkills(guarded, agent, badNames); });
        assertEq('EF-i7 extension removal of bad names removes nothing', extRemoved, []);
        assertTrue('EF-i7 extension removal left settings.json and the other skills', await guardedKept());
        assertEq('EF-i7 extension removal: one WARN line per refused name', extLines.filter(l => l.includes('is not one folder name')).length, badNames.length);
    }

    // EF-i8 a planned .md that cannot be read stops the write; it never lands as an empty file.
    // The filter runs right before the read, so removing the source there is the race "planned, then gone".
    {
        const { writeSkillTree } = await load('core/installer/skill-tree.js');
        const src = await tmpDir('vanish');
        await writeTree(src, { 'SKILL.md': '---\nname: vanish\ndescription: d\n---\nbody\n', 'references/a.md': 'a\n' });
        const target = path.join(await tmpDir('vanish-target'), 'vanish');
        const vanishing = path.join(src, 'references', 'a.md');
        let error = null;
        try {
            await writeSkillTree(src, target, {
                skillName: 'vanish',
                engineId: 'unity',
                filter: rel => {
                    if (rel === 'references/a.md') fsSync.rmSync(vanishing);
                    return true;
                },
            });
        } catch (e) {
            error = e;
        }
        assertTrue('EF-i8 the write stops', error !== null, 'no error');
        assertTrue('EF-i8 the message names the file', error !== null && error.message.includes('references/a.md'), error ? error.message : '');
        assertTrue('EF-i8 no empty file written', !(await exists(path.join(target, 'references', 'a.md'))));
    }
}

// EF-1…EF-4, EB-1 — the engine files of the package skills (task 6).
async function runSourceGuards() {
    const { applyEngineFilter } = await load('core/engine-filter.js');
    const skillsDir = path.join(ROOT, 'skills');
    const known = new Set(getAllEngineIds());

    // EF-1 every skills/*/engines/* folder is a known engine id
    let scanned = 0;
    const unknown = [];
    const forbidden = [];
    const withEngines = [];
    for (const skill of (await fs.readdir(skillsDir)).sort()) {
        const enginesDir = path.join(skillsDir, skill, 'engines');
        if (!(await exists(enginesDir))) continue;
        withEngines.push(skill);
        for (const entry of await fs.readdir(enginesDir, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            scanned++;
            if (!known.has(entry.name)) unknown.push(`${skill}/engines/${entry.name}`);
            if (await exists(path.join(enginesDir, entry.name, 'SKILL.md'))) forbidden.push(`${skill}/engines/${entry.name}/SKILL.md`);
        }
    }
    assertTrue(`EF-1 engine folders are known ids (${scanned} scanned)`, scanned > 0 && unknown.length === 0, scanned === 0 ? 'no skills/*/engines/* folder found' : unknown.join(', '));
    // EF-2 no SKILL.md under engines/<id>/
    assertTrue('EF-2 no skills/*/engines/*/SKILL.md', forbidden.length === 0, forbidden.join(', '));

    // EF-3 no base skill misses an engine file for any engine
    {
        const gaps = [];
        for (const skill of withEngines) {
            for (const id of getAllEngineIds()) {
                const plan = await planEngineOverlay(path.join(skillsDir, skill), id);
                if (plan.missing.length > 0) gaps.push(`${skill}@${id}: ${plan.missing.join(', ')}`);
            }
        }
        assertTrue(`EF-3 no gaps in ${withEngines.length} skill(s) with engine files`, withEngines.length > 0 && gaps.length === 0, gaps.join('; ') || 'no skill with engines/ found');
    }

    // EF-4 the retired engine-template layer is gone
    {
        const retired = ['data/engine-templates', 'skillTemplates', 'installEngineTemplates', 'getEngineTemplatesDir'];
        const hits = [];
        const self = path.join(ROOT, 'scripts', 'test-engine-files.mjs');
        const roots = ['src', 'skills', 'subagents', 'data', 'docs', 'scripts'];
        let files = 0;
        async function walk(dir) {
            for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
                const abs = path.join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (entry.name === 'node_modules' || entry.name === 'test-fixtures') continue;
                    await walk(abs);
                } else if (entry.isFile() && /\.(ts|mjs|js|sh|md|json|ya?ml)$/.test(entry.name) && abs !== self) {
                    files++;
                    const text = await fs.readFile(abs, 'utf8');
                    for (const word of retired) if (text.includes(word)) hits.push(`${posix(path.relative(ROOT, abs))}: ${word}`);
                }
            }
        }
        for (const r of roots) if (await exists(path.join(ROOT, r))) await walk(path.join(ROOT, r));
        assertTrue(`EF-4 retired engine-template names gone (${files} files scanned)`, files > 0 && hits.length === 0, hits.join('\n  '));
        assertTrue('EF-4 data/engine-templates does not exist', !(await exists(path.join(ROOT, 'data', 'engine-templates'))));
    }

    // EB-1 engine markers stand on their own lines and balance in skills/ and subagents/
    {
        let files = 0;
        const broken = [];
        async function walk(dir) {
            for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
                const abs = path.join(dir, entry.name);
                if (entry.isDirectory()) await walk(abs);
                else if (entry.isFile() && entry.name.endsWith('.md')) {
                    files++;
                    try {
                        applyEngineFilter((await fs.readFile(abs, 'utf8')).replace(/\r\n/g, '\n'), 'unity');
                    } catch (error) {
                        broken.push(`${posix(path.relative(ROOT, abs))}: ${error.message}`);
                    }
                }
            }
        }
        await walk(path.join(ROOT, 'skills'));
        await walk(path.join(ROOT, 'subagents'));
        assertTrue(`EB-1 engine markers well formed (${files} files scanned)`, files > 0 && broken.length === 0, broken.join('\n  '));
    }
}

console.log(`\nengine-files: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
