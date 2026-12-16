// `unikit-ai engine set`: unit tests of the `--bridges` parser (ENS-u1…ENS-u5), the code-rule switch
// (ENS-u6…ENS-u9, ENS-u11…ENS-u13) and the network-failure path of the command (ENS-u10). Imports the compiled build.
// Consumed from scripts/test-skills.sh Part 7f13. Registries are fixtures under scripts/test-fixtures/;
// the official level is the offline fixture, so nothing goes to the network.

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(__filename), '..');
const load = rel => import(pathToFileURL(path.join(ROOT, 'dist', rel)).href);

process.env.UNIKIT_OFFICIAL_REGISTRY_URL ||= path.join(ROOT, 'scripts', 'test-fixtures', 'offline-official');

const { parseBridgesOption } = await load('cli/commands/engine-options.js');
const { switchEngineCodeRules } = await load('core/installer/engine-switch-rules.js');
const { createRegistry } = await load('core/registry/index.js');
const { loadConfig, saveConfig, getModuleTier, getCurrentVersion } = await load('core/config.js');
const { computeContentHash } = await load('core/installer/shared.js');

const FIXTURE = path.join(ROOT, 'scripts', 'test-fixtures', 'schema2-valid');

let passed = 0;
let failed = 0;
function pass(name) { passed++; console.log(`PASS [${name}]`); }
function fail(name, detail) { failed++; console.error(`FAIL [${name}] ${detail}`); }
function assertEq(name, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) pass(name); else fail(name, `\n  expected: ${e}\n  actual:   ${a}`);
}
function assertTrue(name, value, detail = '') { if (value) pass(name); else fail(name, detail || 'expected true'); }
const exists = p => fs.access(p).then(() => true, () => false);

async function captureWarn(fn) {
    const lines = [];
    const original = console.warn;
    console.warn = (...args) => { lines.push(args.join(' ')); };
    try { return { result: await fn(), lines }; } finally { console.warn = original; }
}

// ENS-u1…ENS-u5 — parseBridgesOption
{
    const catalog = ['a', 'b', 'c'];
    assertEq('ENS-u1 none', parseBridgesOption('none', catalog), { ok: true, ids: [] });
    assertEq('ENS-u1 None', parseBridgesOption(' None ', catalog), { ok: true, ids: [] });
    assertEq('ENS-u2 order kept, duplicates dropped', parseBridgesOption('a, b,a', catalog), { ok: true, ids: ['a', 'b'] });
    const empty = parseBridgesOption('a,,b', catalog);
    assertTrue('ENS-u3 empty item', !empty.ok && empty.error.includes('empty item'), JSON.stringify(empty));
    const mixed = parseBridgesOption('none,a', catalog);
    assertTrue('ENS-u4 none mixed with ids', !mixed.ok && mixed.error.includes('none'), JSON.stringify(mixed));
    const unknown = parseBridgesOption('a,nope', catalog);
    assertTrue('ENS-u5 unknown id names the known ones', !unknown.ok && unknown.error.includes('"nope"') && unknown.error.includes('a, b, c'), JSON.stringify(unknown));
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'unikit-ens-'));
let counter = 0;

/** A project on unity with code-style (core) and sample-stack-rule (stack) installed from the fixture. */
async function makeProject({ editCodeStyle = false, extraEntries = [] } = {}) {
    const dir = path.join(tmpRoot, `p${++counter}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, '.unikit.json'), JSON.stringify({
        version: getCurrentVersion(), language: 'en', engine: 'unity', rulesRegistry: FIXTURE,
        engineBridges: { selected: {} }, mcp: { servers: {} }, agents: [],
        rules: { installed: { version: '1.0.0', core: [], stack: [] }, declined: [] },
    }, null, 2));
    const config = await loadConfig(dir);
    const core = path.join(dir, '.unikit', 'memory', 'code', 'core');
    const stack = path.join(dir, '.unikit', 'memory', 'code', 'stack');
    await fs.mkdir(path.join(stack, 'references'), { recursive: true });
    await fs.mkdir(core, { recursive: true });
    const unityCore = await fs.readFile(path.join(FIXTURE, 'code', 'unity', 'core', 'code-style.md'), 'utf8');
    const unityStack = await fs.readFile(path.join(FIXTURE, 'code', 'unity', 'stack', 'sample-stack-rule.md'), 'utf8');
    await fs.writeFile(path.join(core, 'code-style.md'), editCodeStyle ? `${unityCore}\nLOCAL EDIT\n` : unityCore);
    await fs.writeFile(path.join(stack, 'sample-stack-rule.md'), unityStack);
    await fs.copyFile(path.join(FIXTURE, 'code', 'unity', 'stack', 'references', 'sample-stack-rule-quickref.md'), path.join(stack, 'references', 'sample-stack-rule-quickref.md'));
    getModuleTier(config, 'code', 'core').push({ name: 'code-style', source: 'registry', version: '1.0.0', installed_hash: computeContentHash(unityCore) });
    getModuleTier(config, 'code', 'stack').push({ name: 'sample-stack-rule', source: 'registry', version: '1.0.0', installed_hash: computeContentHash(unityStack) });
    for (const extra of extraEntries) {
        await fs.writeFile(path.join(dir, '.unikit', 'memory', 'code', extra.tier, `${extra.name}.md`), extra.text);
        getModuleTier(config, 'code', extra.tier).push(extra.entry);
    }
    return { dir, config, core, stack };
}

// `bundled: null` takes the bundled snapshot out of the chain: with it, an engine the fixture lacks
// is backfilled from the snapshot, which carries every engine.
const switchTo = (project, next, skipIds = new Set(), { bundled } = {}) => switchEngineCodeRules({
    projectDir: project.dir,
    config: project.config,
    previousRegistry: createRegistry(FIXTURE, 'unity'),
    nextRegistry: bundled === null ? createRegistry(FIXTURE, next, null) : createRegistry(FIXTURE, next),
    previousEngineId: 'unity',
    nextEngineId: next,
    skipIds,
});

try {
    // ENS-u6 refetch + remove
    {
        const project = await makeProject();
        const report = await switchTo(project, 'godot');
        const codeStyle = await fs.readFile(path.join(project.core, 'code-style.md'), 'utf8');
        assertTrue('ENS-u6 code-style is the godot text', codeStyle.includes('schema2-valid godot fixture'), codeStyle.slice(0, 120));
        assertTrue('ENS-u6 sample-stack-rule removed', !(await exists(path.join(project.stack, 'sample-stack-rule.md'))));
        assertTrue('ENS-u6 its reference removed', !(await exists(path.join(project.stack, 'references', 'sample-stack-rule-quickref.md'))));
        assertEq('ENS-u6 report', [report.refetched, report.removed, report.engineMissing], [['code-style'], ['sample-stack-rule'], false]);
        const coreState = getModuleTier(project.config, 'code', 'core');
        assertEq('ENS-u6 hash recorded for the new text', coreState[0].installed_hash, computeContentHash(codeStyle));
        assertEq('ENS-u6 stack state empty', getModuleTier(project.config, 'code', 'stack'), []);
    }

    // ENS-u7 a locally edited rule stays, with one WARN
    {
        const project = await makeProject({ editCodeStyle: true });
        const before = await fs.readFile(path.join(project.core, 'code-style.md'), 'utf8');
        const { result, lines } = await captureWarn(() => switchTo(project, 'godot'));
        const after = await fs.readFile(path.join(project.core, 'code-style.md'), 'utf8');
        assertTrue('ENS-u7 edited file untouched', before === after);
        assertEq('ENS-u7 keptModified', result.keptModified, ['code-style']);
        assertEq('ENS-u7 one WARN line', lines.filter(l => l.includes('[WARN][engine-switch-rules] rule "code-style" has local changes')).length, 1);
    }

    // ENS-u8 source: local and a bridge id are not touched
    {
        const project = await makeProject({
            extraEntries: [
                { tier: 'stack', name: 'my-local', text: '# mine\n', entry: { name: 'my-local', source: 'local' } },
                { tier: 'stack', name: 'unity-biome-mcp', text: '# bridge\n', entry: { name: 'unity-biome-mcp', source: 'registry', version: '1.0.0', installed_hash: computeContentHash('# bridge\n') } },
            ],
        });
        await switchTo(project, 'godot', new Set(['unity-biome-mcp']));
        const names = getModuleTier(project.config, 'code', 'stack').map(e => e.name);
        assertEq('ENS-u8 local and bridge entries kept', names, ['my-local', 'unity-biome-mcp']);
        assertTrue('ENS-u8 files kept', await exists(path.join(project.stack, 'my-local.md')) && await exists(path.join(project.stack, 'unity-biome-mcp.md')));
    }

    // ENS-u11 a rule whose file the user deleted is not fetched back: Phase 1 of the `update` pass
    // that follows the switch drops its entry, as it does for any missing file.
    {
        const project = await makeProject();
        await fs.rm(path.join(project.core, 'code-style.md'));
        const report = await switchTo(project, 'godot');
        assertTrue('ENS-u11 the deleted rule does not come back', !(await exists(path.join(project.core, 'code-style.md'))));
        assertTrue('ENS-u11 not reported as refetched', !report.refetched.includes('code-style'), JSON.stringify(report));
    }

    // ENS-u12 a reference file a kept rule lists stays when the removed rule listed it too: the kept
    // rule keeps its text, so its own **References** header names what it still needs.
    {
        const header = '> **References**: references/sample-stack-rule-quickref.md\n';
        const quickref = p => path.join(p.stack, 'references', 'sample-stack-rule-quickref.md');
        const local = await makeProject({
            extraEntries: [{ tier: 'stack', name: 'my-local', text: `# mine\n${header}`, entry: { name: 'my-local', source: 'local' } }],
        });
        await switchTo(local, 'godot');
        assertTrue('ENS-u12 sample-stack-rule removed', !(await exists(path.join(local.stack, 'sample-stack-rule.md'))));
        assertTrue('ENS-u12 the shared reference stays for a local rule', await exists(quickref(local)));

        const edited = await makeProject({
            extraEntries: [{
                tier: 'stack', name: 'edited-rule', text: `# edited\n${header}`,
                entry: { name: 'edited-rule', source: 'registry', version: '1.0.0', installed_hash: computeContentHash('# original\n') },
            }],
        });
        const { result } = await captureWarn(() => switchTo(edited, 'godot'));
        assertEq('ENS-u12 the edited rule is kept', result.keptModified, ['edited-rule']);
        assertTrue('ENS-u12 the shared reference stays for an edited rule', await exists(quickref(edited)));
    }

    // ENS-u13 a kept rule WITHOUT a **References** header: its row in the previous catalog is all that
    // names its reference, and that row keeps the file when a removed rule listed it too. A copy of the
    // fixture gets a second unity stack rule sharing the quickref (the tracked fixture is never edited).
    {
        const registry = path.join(tmpRoot, 'shared-ref-registry');
        await fs.cp(FIXTURE, registry, { recursive: true });
        const manifestPath = path.join(registry, 'manifest.json');
        const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
        manifest.modules.code.engines.unity.stack.push({
            id: 'second-stack-rule', description: 'Second stack rule sharing the quickref (ENS-u13)',
            version: '1.0.0', always: false, references: ['sample-stack-rule-quickref.md'],
        });
        await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));
        const secondText = '# Second stack rule\n\n> **References**: references/sample-stack-rule-quickref.md\n';
        await fs.writeFile(path.join(registry, 'code', 'unity', 'stack', 'second-stack-rule.md'), secondText);

        const project = await makeProject();
        const stackRule = path.join(project.stack, 'sample-stack-rule.md');
        const headerless = (await fs.readFile(stackRule, 'utf8')).split('\n').filter(line => !line.includes('**References**')).join('\n');
        await fs.writeFile(stackRule, `${headerless}\nLOCAL EDIT\n`);
        await fs.writeFile(path.join(project.stack, 'second-stack-rule.md'), secondText);
        getModuleTier(project.config, 'code', 'stack').push({ name: 'second-stack-rule', source: 'registry', version: '1.0.0', installed_hash: computeContentHash(secondText) });

        const { result } = await captureWarn(() => switchEngineCodeRules({
            projectDir: project.dir,
            config: project.config,
            previousRegistry: createRegistry(registry, 'unity'),
            nextRegistry: createRegistry(registry, 'godot'),
            previousEngineId: 'unity',
            nextEngineId: 'godot',
            skipIds: new Set(),
        }));
        assertEq('ENS-u13 second-stack-rule removed, sample-stack-rule kept', [result.removed, result.keptModified], [['second-stack-rule'], ['sample-stack-rule']]);
        assertTrue('ENS-u13 the kept rule has no header', !(await fs.readFile(stackRule, 'utf8')).includes('**References**'));
        assertTrue('ENS-u13 the reference stays by the previous catalog row', await exists(path.join(project.stack, 'references', 'sample-stack-rule-quickref.md')));
    }

    // ENS-u9 the registry has no rules for the engine
    {
        const project = await makeProject();
        const before = JSON.stringify(project.config.rules);
        const { result } = await captureWarn(() => switchTo(project, 'unreal-engine-5', new Set(), { bundled: null }));
        assertTrue('ENS-u9 engineMissing', result.engineMissing === true);
        assertEq('ENS-u9 nothing changed', JSON.stringify(project.config.rules), before);
        const codeStyle = await fs.readFile(path.join(project.core, 'code-style.md'), 'utf8');
        assertTrue('ENS-u9 files untouched', codeStyle.includes('schema2-valid unity fixture'));
    }

    // ENS-u10 the registry does not answer: exit 2, .unikit.json unchanged
    {
        const { runEngineSetCommand } = await load('cli/commands/engine.js');
        const project = await makeProject();
        await saveConfig(project.dir, project.config);
        const configPath = path.join(project.dir, '.unikit.json');
        const before = await fs.readFile(configPath, 'utf8');
        const deadRegistry = () => ({
            fetchModuleManifest: async () => null,
            getModuleRules: () => [],
        });
        const originalExit = process.exit;
        const originalError = console.error;
        const errors = [];
        let code = null;
        process.exit = c => { throw { exitCode: c }; };
        console.error = (...args) => { errors.push(args.join(' ')); };
        try {
            await runEngineSetCommand(project.dir, 'godot', { bridges: 'none' }, { stdinTTY: false, stdoutTTY: false, createRegistry: deadRegistry });
        } catch (error) {
            code = error && typeof error === 'object' && 'exitCode' in error ? error.exitCode : `threw ${error}`;
        } finally {
            process.exit = originalExit;
            console.error = originalError;
        }
        assertEq('ENS-u10 exit code 2', code, 2);
        assertTrue('ENS-u10 the registry message', errors.some(l => l.includes('Rules registry unreachable')), errors.join('\n'));
        assertTrue('ENS-u10 .unikit.json unchanged', (await fs.readFile(configPath, 'utf8')) === before);
    }
} catch (error) {
    fail('ENS', error instanceof Error ? error.stack ?? error.message : String(error));
} finally {
    await fs.rm(tmpRoot, { recursive: true, force: true });
}

console.log(`\nengine-set: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
