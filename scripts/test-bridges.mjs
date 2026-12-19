// Guards for the engine-bridge layer: BR-* (catalog seams, selection, hashing, BRIDGES.md, migrations).
// Consumed from scripts/test-skills.sh (Part 7e5). Imports the compiled build because tests run
// after `ensure_build` in the parent harness. Writes nothing into the repository: every project is a
// temporary directory.
//
// Every guard counts what it looked at; a guard that looked at nothing fails ("scanned nothing"),
// because a scan that finds nothing is indistinguishable from a scan that is broken.

import path from 'path';
import os from 'os';
import fs from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';

// ── Constants ────────────────────────────────────────────────────────────────

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const dist = (rel) => import(pathToFileURL(path.join(ROOT, 'dist', rel)).href);

const BRIDGES_DIR_ENV_VAR = 'UNIKIT_BRIDGES_DIR';
const PACKAGE_BRIDGES_DIR_NAME = 'engine-bridges';
const SEAM_TMP_PREFIX = 'br-s1-';
const MIN_BRIDGE_FILES = 6;

// ── Harness ──────────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function fail(guard, detail) {
    failed++;
    console.error(`FAIL [${guard}] ${detail}`);
}

function pass(guard, what, count) {
    passed++;
    console.log(`PASS [${guard}] ${what}${count === undefined ? '' : ` (${count})`}`);
}

// Reports one guard: nothing scanned is a failure, every violation is a failure, otherwise a pass.
function report(guard, what, scanned, violations) {
    if (scanned === 0) {
        fail(guard, `${what}: scanned nothing`);
        return;
    }
    for (const violation of violations) fail(guard, violation);
    if (violations.length === 0) pass(guard, what, scanned);
}

function assertEq(guard, what, actual, expected) {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) pass(guard, what);
    else fail(guard, `${what}\n  expected: ${e}\n  actual:   ${a}`);
}

// An exception inside a group must not take the whole run down silently.
async function group(name, fn) {
    try {
        await fn();
    } catch (error) {
        fail(name, `threw: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
    }
}

// ── BR-S: dev seams of the catalog ───────────────────────────────────────────

await group('BR-S', async () => {
    const fsModule = await dist('utils/fs.js');
    const engines = await dist('core/engines.js');
    const before = passed;

    const saved = process.env[BRIDGES_DIR_ENV_VAR];
    try {
        delete process.env[BRIDGES_DIR_ENV_VAR];
        const packaged = fsModule.getBridgesDir();
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), SEAM_TMP_PREFIX));
        try {
            process.env[BRIDGES_DIR_ENV_VAR] = tmp;
            assertEq('BR-S1', 'the override wins', fsModule.getBridgesDir(), tmp);
        } finally {
            fs.rmSync(tmp, { recursive: true, force: true });
        }
        delete process.env[BRIDGES_DIR_ENV_VAR];
        assertEq('BR-S1', 'the package default returns once the override is gone', fsModule.getBridgesDir(), packaged);
        assertEq('BR-S1', 'the package default is the engine-bridges folder', path.basename(packaged), PACKAGE_BRIDGES_DIR_NAME);
        assertEq('BR-S1', 'the package default exists', fs.existsSync(packaged), true);
    } finally {
        if (saved === undefined) delete process.env[BRIDGES_DIR_ENV_VAR];
        else process.env[BRIDGES_DIR_ENV_VAR] = saved;
    }

    assertEq('BR-S2', 'unity names its bridges folder', engines.getEngineConfig('unity').bridgesDir, 'unity');
    assertEq('BR-S2', 'godot-net shares the godot folder', engines.getEngineConfig('godot-net').bridgesDir, 'godot');
    assertEq('BR-S2', 'mcpDir is gone from EngineConfig', 'mcpDir' in engines.getEngineConfig('unity'), false);
    assertEq('BR-S2', 'the engine-level documentation fields are gone from EngineConfig',
        ['docSources' in engines.getEngineConfig('unity'), 'docContext7' in engines.getEngineConfig('unity')], [false, false]);

    report('BR-S', 'seam checks ran', passed - before, []);
});

// ── BR-1: every file of the bridge catalog is a bridge ───────────────────────

await group('BR-1', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const bridgesRoot = path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME);
    const violations = [];
    let files = 0;
    let parsed = 0;

    for (const engineDir of fs.readdirSync(bridgesRoot)) {
        const dirPath = path.join(bridgesRoot, engineDir);
        if (!fs.statSync(dirPath).isDirectory()) continue;
        for (const file of fs.readdirSync(dirPath)) {
            if (!file.endsWith('.json')) continue;
            files++;
            const rel = `${PACKAGE_BRIDGES_DIR_NAME}/${engineDir}/${file}`;
            const entry = parseMcpServerEntry(JSON.parse(fs.readFileSync(path.join(dirPath, file), 'utf8')), dirPath, file);
            if (entry === null) {
                violations.push(`${rel}: the parser refused the file`);
                continue;
            }
            parsed++;
            if (entry.isEngine !== true) violations.push(`${rel}: is_engine is not true`);
        }
    }

    // Counted against the directory listing, not a literal: the catalog grows with every bridge added.
    if (parsed !== files) violations.push(`parsed ${parsed} of ${files} files`);
    if (parsed < MIN_BRIDGE_FILES) violations.push(`only ${parsed} bridge file(s), expected at least ${MIN_BRIDGE_FILES}`);
    report('BR-1', 'every engine-bridges/*/*.json parses and declares is_engine', files, violations);
});

await group('BR-names', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const raw = { key: 'tool', code: 'vendor', fullName: 'Tool (Engine 1+)', shortName: 'Tool', config: { command: 'tool' } };
    const parsed = parseMcpServerEntry(raw, '.', 'tool.json');
    assertEq('BR-names', 'the parser preserves both names independently',
        [parsed?.fullName, parsed?.shortName], [raw.fullName, raw.shortName]);
    for (const field of ['fullName', 'shortName']) {
        for (const value of [undefined, '', '   ', 42]) {
            assertEq('BR-names', `${field} must be a non-empty string (${JSON.stringify(value)})`,
                parseMcpServerEntry({ ...raw, [field]: value }, '.', 'tool.json'), null);
        }
    }
    const { discoverMcpServers } = await dist('core/mcp.js');
    for (const engine of ['unity', 'godot', 'godot-net', 'unreal-engine-5']) {
        const servers = await discoverMcpServers(engine);
        for (const [id, entry] of servers) {
            assertEq('BR-names', `${engine}/${id} has a short name without bracketed comments`,
                typeof entry.shortName === 'string' && entry.shortName.length > 0 && !/[()[\]]/.test(entry.shortName), true);
        }
    }
});

// ── BR-C: the config shape and the selection helpers ─────────────────────────

function tempProject(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeRawConfig(dir, config) {
    fs.writeFileSync(path.join(dir, '.unikit.json'), `${JSON.stringify(config, null, 2)}\n`);
}

function readRawConfig(dir) {
    return JSON.parse(fs.readFileSync(path.join(dir, '.unikit.json'), 'utf8'));
}

// A catalog entry as the selection helpers see it: only the fields they read.
function catalogEntry(fileId, code, kind, order) {
    const entry = { key: fileId, code, kind, isEngine: true, fullName: fileId, shortName: fileId, originDir: 'unity' };
    if (order !== undefined) entry.order = order;
    return [fileId, entry];
}

await group('BR-C', async () => {
    const config = await dist('core/config.js');
    const selection = await dist('core/bridges/selection.js');
    const before = passed;

    const dir = tempProject('br-c-');
    try {
        writeRawConfig(dir, {
            version: '3.0.0', engine: 'unity', rulesRegistry: null,
            mcp: { servers: { context7: 'context7' } },
            engineBridges: { selected: { 'unity-biome-mcp': 'unity-biome-mcp' } },
            agents: [],
        });
        const loaded = await config.loadConfig(dir);
        assertEq('BR-C1', 'both maps are read', [loaded.mcp.servers, loaded.engineBridges.selected],
            [{ context7: 'context7' }, { 'unity-biome-mcp': 'unity-biome-mcp' }]);
        await config.saveConfig(dir, loaded);
        const reloaded = await config.loadConfig(dir);
        assertEq('BR-C1', 'a load-save round does not lose the bridge map', reloaded.engineBridges.selected, { 'unity-biome-mcp': 'unity-biome-mcp' });
        assertEq('BR-C1', 'the saved key order puts engineBridges right behind mcp',
            Object.keys(readRawConfig(dir)).slice(0, 5), ['version', 'engine', 'rulesRegistry', 'mcp', 'engineBridges']);

        writeRawConfig(dir, {
            version: '2.5.0', engine: 'unity', engineMcpKey: 'UnityMCP', rulesRegistry: null,
            mcp: { servers: { 'unity-biome-mcp': 'UnityMCP' } }, agents: [],
        });
        const legacy = await config.loadConfig(dir);
        assertEq('BR-C2', 'a 2.x file loads with an empty bridge map', legacy.engineBridges.selected, {});
        assertEq('BR-C2', 'the scalar is not carried into the loaded config', 'engineMcpKey' in legacy, false);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    const discovered = new Map([
        catalogEntry('mcp-late', 'late', 'mcp', 2),
        catalogEntry('mcp-first', 'first', 'mcp', 1),
        catalogEntry('cli-zero', 'cli', 'cli', 0),
    ]);
    assertEq('BR-C3', 'the first MCP bridge in the package order gives the code', selection.resolveMcpBridgeCode(discovered, ['mcp-late', 'mcp-first', 'cli-zero']), 'first');
    assertEq('BR-C3', 'an empty selection gives null', selection.resolveMcpBridgeCode(discovered, []), null);
    assertEq('BR-C3', 'a selection of the CLI bridge alone gives null', selection.resolveMcpBridgeCode(discovered, ['cli-zero']), null);
    assertEq('BR-C3', 'the order the ids are listed in is not an input', selection.resolveMcpBridgeCode(discovered, ['mcp-first', 'mcp-late']), selection.resolveMcpBridgeCode(discovered, ['mcp-late', 'mcp-first']));

    const mixed = new Map([
        catalogEntry('b-tie', 'b', 'mcp', 1),
        catalogEntry('a-tie', 'a', 'mcp', 1),
        catalogEntry('no-order', 'n', 'mcp'),
        catalogEntry('second', 's', 'mcp', 2),
    ]);
    assertEq('BR-C4', 'order ascending, no order last, ties by file id',
        selection.orderBridges(mixed, ['no-order', 'second', 'b-tie', 'a-tie', 'gone']).map(bridge => bridge.fileId),
        ['a-tie', 'b-tie', 'second', 'no-order']);
    assertEq('BR-C4', 'selectionOf copies both maps',
        selection.selectionOf({ mcp: { servers: { a: 'x' } }, engineBridges: { selected: { b: 'y' } } }), { mcp: { a: 'x' }, bridges: { b: 'y' } });

    report('BR-C', 'config and selection checks ran', passed - before, []);
});

// ── BR-W: the wizard's bridge helpers ────────────────────────────────────────

await group('BR-W', async () => {
    const wizard = await dist('cli/wizard/prompts.js');
    const before = passed;

    const entries = [
        { fileId: 'zz-no-order', fullName: 'Z', shortName: 'Z', isEngine: true },
        { fileId: 'coplay-unity-mcp', fullName: 'C', shortName: 'C', isEngine: true, order: 2 },
        { fileId: 'unity-biome-mcp', fullName: 'B', shortName: 'B', isEngine: true, order: 1 },
    ];
    assertEq('BR-W1', 'a fresh install checks the first MCP bridge of the package order', [...wizard.defaultBridgeIds(entries)], ['unity-biome-mcp']);
    assertEq('BR-W1', 'a catalog of CLI bridges checks the first bridge by default',
        [...wizard.defaultBridgeIds([{ fileId: 'cli-a', fullName: 'A', shortName: 'A', isEngine: true, kind: 'cli', order: 1 }])], ['cli-a']);

    const defaults = wizard.defaultBridgeIds(entries);
    assertEq('BR-W2', 'null (fresh install) follows the defaults', [wizard.isBridgePreselected('unity-biome-mcp', null, defaults), wizard.isBridgePreselected('coplay-unity-mcp', null, defaults)], [true, false]);
    assertEq('BR-W2', 'an array (re-init) mirrors the previous choice', [wizard.isBridgePreselected('coplay-unity-mcp', ['coplay-unity-mcp'], defaults), wizard.isBridgePreselected('unity-biome-mcp', ['coplay-unity-mcp'], defaults)], [true, false]);
    assertEq('BR-W2', 'an empty array is not a fresh install', wizard.isBridgePreselected('unity-biome-mcp', [], defaults), false);

    report('BR-W', 'wizard helper checks ran', passed - before, []);
});

// ── BR-4: the source hash takes the SET of bridges, not their order ──────────

await group('BR-4', async () => {
    const hashing = await dist('core/installer/hashing.js');
    const before = passed;

    const skillDir = tempProject('br-4-');
    try {
        fs.writeFileSync(path.join(skillDir, 'SKILL.md'), '---\nname: unikit-sample\n---\nbody\n');
        const hashOf = (selection) => hashing.computeSourceHashWithTemplate(skillDir, 'unity', 'unikit-sample', 'claude', selection);

        const base = await hashOf({ mcp: { context7: 'context7' }, bridges: { a: 'x', b: 'y' } });
        assertEq('BR-4a', 'the key order of the bridge map is not an input', await hashOf({ mcp: { context7: 'context7' }, bridges: { b: 'y', a: 'x' } }), base);
        assertEq('BR-4b', 'adding a bridge changes the hash', (await hashOf({ mcp: { context7: 'context7' }, bridges: { a: 'x', b: 'y', c: 'z' } })) !== base, true);
        assertEq('BR-4b', 'a new code under the same key changes the hash', (await hashOf({ mcp: { context7: 'context7' }, bridges: { a: 'x2', b: 'y' } })) !== base, true);
        assertEq('BR-4c', 'moving a pair from the MCP map to the bridge map changes the hash',
            (await hashOf({ mcp: { context7: 'context7', a: 'x' }, bridges: { b: 'y' } })) !== base, true);
        assertEq('BR-4d', 'an empty selection is stable between calls', await hashOf({ mcp: {}, bridges: {} }), await hashOf({ mcp: {}, bridges: {} }));
    } finally {
        fs.rmSync(skillDir, { recursive: true, force: true });
    }

    report('BR-4', 'hash checks ran', passed - before, []);
});

// ── BR-7a: the 3.0.0 config split, in process ────────────────────────────────

await group('BR-7a', async () => {
    const { runProjectMemoryMigrations } = await dist('core/memory-migrations/index.js');
    const before = passed;

    const run = async (config) => {
        const dir = tempProject('br-7a-');
        try {
            writeRawConfig(dir, config);
            await runProjectMemoryMigrations(dir, config.version);
            return readRawConfig(dir);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    };
    const rules = { installed: { version: '1.0.0', modules: { code: { core: [], stack: [] } } } };

    for (const version of ['2.5.0', '2.2.0']) {
        const result = await run({
            version, engine: 'unity', engineMcpKey: 'unity-biome-mcp',
            mcp: { servers: { 'unity-biome-mcp': 'unity-biome-mcp', context7: 'context7' } }, agents: [], rules,
        });
        assertEq('BR-7a', `${version}: the engine server is split from the universal one, the scalar is gone`,
            [result.engineBridges, result.mcp.servers, 'engineMcpKey' in result],
            [{ selected: { 'unity-biome-mcp': 'unity-biome-mcp' } }, { context7: 'context7' }, false]);
    }

    const empty = await run({ version: '2.5.0', engine: 'unity', engineMcpKey: null, mcp: { servers: {} }, agents: [], rules });
    assertEq('BR-7a', 'an empty selection still ends in the 3.0.0 shape', [empty.engineBridges, 'engineMcpKey' in empty], [{ selected: {} }, false]);

    const removed = await run({ version: '2.5.0', engine: 'unity', engineMcpKey: 'OldCode', mcp: { servers: { 'removed-vendor': 'OldCode' } }, agents: [], rules });
    assertEq('BR-7a', 'a server whose file is gone is recognised by the old scalar', removed.engineBridges, { selected: { 'removed-vendor': 'OldCode' } });

    report('BR-7a', 'config split checks ran', passed - before, []);
});

// ── BR-2: the entry fields every bridge shares ──

// Runs `fn` with console.warn captured; returns what it printed. The parsers warn instead of throwing.
function captureWarnings(fn) {
    const original = console.warn;
    const lines = [];
    console.warn = (...args) => { lines.push(args.join(' ')); };
    try {
        return { result: fn(), lines };
    } finally {
        console.warn = original;
    }
}

// Same, for an async body.
async function captureWarningsAsync(fn) {
    const original = console.warn;
    const lines = [];
    console.warn = (...args) => { lines.push(args.join(' ')); };
    try {
        return { result: await fn(), lines };
    } finally {
        console.warn = original;
    }
}

await group('BR-2', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const bridgesRoot = path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME);
    const violations = [];
    const orderByDir = new Map();
    let files = 0;

    for (const engineDir of fs.readdirSync(bridgesRoot)) {
        const dirPath = path.join(bridgesRoot, engineDir);
        if (!fs.statSync(dirPath).isDirectory()) continue;
        for (const file of fs.readdirSync(dirPath)) {
            if (!file.endsWith('.json')) continue;
            files++;
            const rel = `${PACKAGE_BRIDGES_DIR_NAME}/${engineDir}/${file}`;
            const { result: entry, lines } = captureWarnings(() => parseMcpServerEntry(JSON.parse(fs.readFileSync(path.join(dirPath, file), 'utf8')), dirPath, file));
            if (lines.length > 0) violations.push(`${rel}: the parser warned: ${lines.join(' | ')}`);
            if (entry === null) continue;

            if (typeof entry.order !== 'number') violations.push(`${rel}: a bridge has no numeric order`);
            const seen = orderByDir.get(engineDir) ?? new Map();
            if (typeof entry.order === 'number' && seen.has(entry.order)) violations.push(`${rel}: order ${entry.order} is also ${seen.get(entry.order)}`);
            if (typeof entry.order === 'number') seen.set(entry.order, file);
            orderByDir.set(engineDir, seen);
        }
    }
    report('BR-2', 'every bridge parses without a warning and has a unique numeric order', files, violations);

    // The negative half: a malformed optional value is dropped with a warning, the entry survives.
    const base = { key: 'x', code: 'x', fullName: 'X', shortName: 'X', is_engine: true, config: { command: 'x' }, docs: { repo: 'https://example.test/x' } };
    const parsed = (patch) => captureWarnings(() => parseMcpServerEntry({ ...base, ...patch }, '.', 'x.json'));

    assertEq('BR-2', 'a docs.sources field of an older card is ignored without a warning',
        [parsed({ docs: { ...base.docs, sources: [{ kind: 'git', id: 's', repo: 'https://example.test/x', into: 'a' }] } }).lines.length, parsed({ docs: { ...base.docs, sources: [] } }).result.docs],
        [0, { repo: 'https://example.test/x' }]);

    const badSetup = parsed({ setup: [{ by: 'robot', run: 'x' }, { by: 'human', run: 'install it' }] });
    assertEq('BR-2', 'a setup line with an unknown actor is dropped, the good one stays', badSetup.result.setup, [{ by: 'human', run: 'install it' }]);
    assertEq('BR-2', 'a dropped setup line is announced once', badSetup.lines.length, 1);

    const requires = parsed({ requires: { cli: '1.0.0-beta.14', package: '0.9', engineVersion: '6000.0', extra: 'ignored' } }).result.requires;
    assertEq('BR-2', 'requires keeps a prerelease, a short version and an engine version', requires, { engineVersion: '6000.0', cli: '1.0.0-beta.14', package: '0.9' });
    assertEq('BR-2', 'a requires value that is not a version is dropped', parsed({ requires: { cli: 'newest' } }).result.requires, undefined);
    assertEq('BR-2', 'detect keeps a bare binary name and drops a path', parsed({ detect: { binary: 'tool', projectVersionFile: 'a/../b' } }).result.detect, { binary: 'tool' });
    assertEq('BR-2', 'a kind that is neither mcp nor cli drops the entry', parsed({ kind: 'robot' }).result, null);
    assertEq('BR-2', 'a missing kind is mcp', parsed({}).result.kind, 'mcp');
});

// ── BR-3: the BRIDGES.md renderer ────────────────────────────────────────────

await group('BR-3', async () => {
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const before = passed;

    const entry = (code, extra = {}) => ({ key: code, code, isEngine: true, kind: 'mcp', fullName: code, shortName: code, originDir: 'unity', ...extra });
    const input = (order) => ({
        engineId: 'unity',
        bridges: order.map(id => ({
            fileId: id,
            hasRulesTree: id === 'mcp-a',
            entry: id === 'mcp-a'
                ? entry('mcp-a', { docs: { context7: '/x/a', repo: 'https://example.test/a' } })
                : entry('mcp-b', { setup: [{ by: 'human', run: 'install b' }, { by: 'agent-confirmed', run: 'configure b' }] }),
        })),
        unselected: [],
    });

    const text = renderBridgesManifest(input(['mcp-a', 'mcp-b']));
    const lines = text.split('\n');
    assertEq('BR-3', 'the first line says the file is generated', lines[0].startsWith('<!-- Generated by unikit-ai'), true);
    assertEq('BR-3', 'the default order is a numbered table of the bridges in the order given',
        text.includes('\ndefault order:\n\n| # | bridge | kind |\n|---|---|---|\n| 1 | mcp-a | mcp |\n| 2 | mcp-b | mcp |\n'), true);
    assertEq('BR-3', 'one block per bridge, in order', lines.filter(line => line.startsWith('## ')), ['## mcp-a', '## mcp-b']);
    assertEq('BR-3', 'a block opens with a field table', text.includes('## mcp-a\n\n| field | value |\n|---|---|\n| kind | mcp |\n'), true);
    assertEq('BR-3', 'a bridge with a tree names its INDEX, one without says none',
        [text.includes('| rules | .unikit/system/engine-bridges/mcp-a/INDEX.md |\n'), text.includes('| rules | none |\n')], [true, true]);
    assertEq('BR-3', 'setup is a table that says who performs each line',
        text.includes('Setup:\n\n| who | what to do |\n|---|---|\n| human | install b |\n| agent, confirm first | configure b |\n'), true);
    assertEq('BR-3', 'the notes of a bridge are named after it', text.includes('| notes | .unikit/bridge-notes/mcp-a.md |\n'), true);
    assertEq('BR-3', 'there is no docs row and no docs sources block', [text.includes('\n| docs | '), text.includes('docs sources')], [false, false]);
    assertEq('BR-3', 'a block names the stack rule of its bridge',
        text.includes('| guide | .unikit/memory/code/stack/mcp-a.md (the stack rule of this bridge, when it is installed) |\n'), true);
    assertEq('BR-3', 'the same input renders the same text', renderBridgesManifest(input(['mcp-a', 'mcp-b'])), text);
    assertEq('BR-3', 'no undefined or null leaks into the text', /undefined|\bnull\b/.test(text), false);
    assertEq('BR-3', 'a text ends in exactly one newline', text.endsWith('\n') && !text.endsWith('\n\n'), true);
    assertEq('BR-3', 'the order file is pointed at, not stored', text.includes('\norder: .unikit/bridges.yaml - '), true);
    assertEq('BR-3', 'the routing file is pointed at, not stored', text.includes('\nrouting: .unikit/bridge-routing.md - '), true);
    assertEq('BR-3', 'the retired config key is no longer mentioned', text.includes('engine_bridges'), false);
    assertEq('BR-3', 'a pipe in a value cannot end its cell',
        renderBridgesManifest({ ...input(['mcp-a']), bridges: [{ fileId: 'mcp-a', hasRulesTree: false, entry: entry('mcp-a', { setup: [{ by: 'human', run: 'a | b' }] }) }] }).includes('| human | a \\| b |\n'), true);
    assertEq('BR-3', 'three bridges are numbered 1 to 3',
        renderBridgesManifest({ ...input(['mcp-a']), bridges: ['x', 'y', 'z'].map(id => ({ fileId: id, hasRulesTree: false, entry: entry(id) })) }).includes('| 3 | z | mcp |\n'), true);

    report('BR-3', 'renderer checks ran', passed - before, []);
});

// ── BR-5a: the adapter seam ──────────────────────────────────────────────────

await group('BR-5a', async () => {
    const { getBridgeAdapter } = await dist('core/bridges/adapter.js');
    const before = passed;

    const adapter = getBridgeAdapter('mcp');
    assertEq('BR-5a', 'an MCP bridge grants mcp__<code>__<tool>', adapter.grantEntries({ code: 'x' }, ['*', 't']), ['mcp__x__*', 'mcp__x__t']);
    assertEq('BR-5a', 'an MCP bridge is registered in the settings file', adapter.registersInSettings, true);
    assertEq('BR-5a', 'an unregistered kind throws', (() => { try { getBridgeAdapter('nope'); return false; } catch { return true; } })(), true);

    report('BR-5a', 'adapter checks ran', passed - before, []);
});

// ── BR-3b: the installer of BRIDGES.md and the per-bridge trees ──────────────

function treeSnapshot(dir) {
    const out = [];
    const walk = (current) => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else out.push(`${path.relative(dir, full)}:${fs.readFileSync(full, 'utf8').length}:${fs.statSync(full).mtimeMs}`);
        }
    };
    if (fs.existsSync(dir)) walk(dir);
    return out.sort();
}

await group('BR-3b', async () => {
    const { installEngineBridges, readPreviousBridgeSet } = await dist('core/installer/engine-bridges.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const before = passed;

    const discovered = await discoverMcpServers('unity');
    const project = tempProject('br-3b-');
    const layer = path.join(project, '.unikit', 'system', 'engine-bridges');
    try {
        assertEq('BR-3b', 'there is no record of a previous set before the first install', await readPreviousBridgeSet(project), null);

        await installEngineBridges(project, 'unity', discovered, ['unity-biome-mcp', 'coplay-unity-mcp']);
        assertEq('BR-3b', 'two bridges deliver two trees and BRIDGES.md',
            ['unity-biome-mcp/INDEX.md', 'coplay-unity-mcp/INDEX.md', 'BRIDGES.md'].map(rel => fs.existsSync(path.join(layer, rel))), [true, true, true]);
        const manifest = fs.readFileSync(path.join(layer, 'BRIDGES.md'), 'utf8');
        assertEq('BR-3b', 'BRIDGES.md carries the default order of the package as a numbered table', manifest.includes('\n| 1 | unity-biome-mcp | mcp |\n| 2 | coplay-unity-mcp | mcp |\n'), true);
        const stampUnderHeading = (rel) => {
            const lines = fs.readFileSync(path.join(layer, rel), 'utf8').split('\n');
            return /^#{1,6} /.test(lines[0]) && lines.slice(1, 6).join('\n') === '\n| field | value |\n|---|---|\n| bridge | coplay-unity-mcp |\n';
        };
        assertEq('BR-3b', 'every delivered markdown file starts with its title and carries the stamp table of its own bridge under it',
            ['coplay-unity-mcp/INDEX.md', 'coplay-unity-mcp/verification.md'].map(stampUnderHeading), [true, true]);
        assertEq('BR-3b', 'the previous set is read back from BRIDGES.md', await readPreviousBridgeSet(project), ['unity-biome-mcp', 'coplay-unity-mcp']);

        const snapshot = treeSnapshot(layer);
        await installEngineBridges(project, 'unity', discovered, ['unity-biome-mcp', 'coplay-unity-mcp']);
        assertEq('BR-3b', 'a second identical install changes nothing in the layer', treeSnapshot(layer).map(s => s.replace(/:[0-9.]+$/, '')), snapshot.map(s => s.replace(/:[0-9.]+$/, '')));

        await installEngineBridges(project, 'unity', discovered, ['coplay-unity-mcp']);
        assertEq('BR-3b', 'dropping a bridge removes its whole tree and its block', [fs.existsSync(path.join(layer, 'unity-biome-mcp')), fs.readFileSync(path.join(layer, 'BRIDGES.md'), 'utf8').includes('## unity-biome-mcp')], [false, false]);

        fs.mkdirSync(path.join(project, '.unikit', 'system', 'engine-mcp'), { recursive: true });
        fs.writeFileSync(path.join(project, '.unikit', 'system', 'engine-mcp', 'x.md'), 'old');
        await installEngineBridges(project, 'unity', discovered, ['coplay-unity-mcp']);
        assertEq('BR-3b', 'the 2.x engine-mcp folder is swept', fs.existsSync(path.join(project, '.unikit', 'system', 'engine-mcp')), false);

        await installEngineBridges(project, 'unity', discovered, []);
        assertEq('BR-3b', 'an empty selection leaves no layer at all', fs.existsSync(layer), false);
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }

    report('BR-3b', 'installer checks ran', passed - before, []);
});

// ── BR-6: notes follow the set of bridges ────────────────────────────────────

await group('BR-6', async () => {
    const { swapBridgeNotes } = await dist('core/installer/bridge-notes.js');
    const before = passed;

    const project = tempProject('br-6-');
    const notes = path.join(project, '.unikit', 'bridge-notes');
    const active = (id) => path.join(notes, `${id}.md`);
    const archived = (id, index) => path.join(notes, 'archive', index ? `${id}.${index}.md` : `${id}.md`);
    const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const known = new Set(['a', 'b', 'c']);
    try {
        put(active('a'), 'A');
        await swapBridgeNotes(project, ['a'], ['b'], known);
        assertEq('BR-6', 'a bridge that left has its log parked under its own id', [read(active('a')), read(archived('a'))], [null, 'A']);

        put(active('b'), 'B');
        await swapBridgeNotes(project, ['b'], ['a'], known);
        assertEq('BR-6', 'a bridge that came back gets its own log restored', [read(active('a')), read(archived('b'))], ['A', 'B']);

        put(archived('a'), 'ORPHAN');
        put(active('a'), 'A2');
        const collision = await captureWarningsAsync(() => swapBridgeNotes(project, ['a'], ['b'], known));
        assertEq('BR-6', 'a taken archive slot is never overwritten', [read(archived('a')), read(archived('a', 1))], ['ORPHAN', 'A2']);
        assertEq('BR-6', 'the collision is announced', collision.lines.some(line => line.includes('archive name taken')), true);

        put(active('a'), 'A3'); put(active('b'), 'B3'); put(archived('c'), 'C');
        await captureWarningsAsync(() => swapBridgeNotes(project, ['a', 'b'], ['b', 'c'], known)); // a taken slot again: expected noise
        assertEq('BR-6', 'a set that changes in part moves only the difference', [read(active('b')), read(active('a')), read(active('c'))], ['B3', null, 'C']);

        put(active('a'), 'A4'); put(path.join(notes, 'mine.md'), 'USER');
        await captureWarningsAsync(() => swapBridgeNotes(project, null, ['b'], known)); // a taken slot again: expected noise
        assertEq('BR-6', 'with no record of the previous set only a known bridge is parked', [read(active('a')), read(path.join(notes, 'mine.md'))], [null, 'USER']);

        const snapshot = treeSnapshot(notes);
        await swapBridgeNotes(project, ['b'], ['b'], known);
        assertEq('BR-6', 'the same set touches nothing', treeSnapshot(notes), snapshot);
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }

    report('BR-6', 'notes swap checks ran', passed - before, []);
});

// ── BR-7b: the 3.0.0 notes relocation, in process ────────────────────────────

await group('BR-7b', async () => {
    const { runProjectMemoryMigrations } = await dist('core/memory-migrations/index.js');
    const before = passed;

    const project = tempProject('br-7b-');
    const unikit = path.join(project, '.unikit');
    try {
        writeRawConfig(project, {
            version: '2.5.0', engine: 'unity', engineMcpKey: 'unity-biome-mcp',
            mcp: { servers: { 'unity-biome-mcp': 'unity-biome-mcp' } }, agents: [],
            rules: { installed: { version: '1.0.0', modules: { code: { core: [], stack: [] } } } },
        });
        fs.mkdirSync(path.join(unikit, 'memory', 'code', 'core'), { recursive: true });
        fs.mkdirSync(path.join(unikit, 'memory', 'code', 'stack'), { recursive: true });
        fs.mkdirSync(path.join(unikit, 'code'), { recursive: true });
        fs.writeFileSync(path.join(unikit, 'MCP-RECHECK-NOTES.md'), '# F\n\nserver:  unity-biome-mcp\n\n## Findings\n\nkeep\n');
        fs.writeFileSync(path.join(unikit, 'MCP-RECHECK-NOTES.archive.coplay-unity-mcp.1.md'), 'server: coplay-unity-mcp\n');
        await runProjectMemoryMigrations(project, '2.5.0');

        assertEq('BR-7b', 'the active log moved and its header key changed with the spacing kept',
            fs.readFileSync(path.join(unikit, 'bridge-notes', 'unity-biome-mcp.md'), 'utf8'), '# F\n\nbridge:  unity-biome-mcp\n\n## Findings\n\nkeep\n');
        assertEq('BR-7b', 'an indexed archive moved under archive/ with its index', fs.existsSync(path.join(unikit, 'bridge-notes', 'archive', 'coplay-unity-mcp.1.md')), true);
        assertEq('BR-7b', 'nothing of the old layout is left', fs.readdirSync(unikit).filter(name => name.startsWith('MCP-RECHECK-NOTES')), []);

        fs.writeFileSync(path.join(unikit, 'MCP-RECHECK-NOTES.md'), '# No owner here\n');
        const skipped = await captureWarningsAsync(() => runProjectMemoryMigrations(project, '2.5.0'));
        assertEq('BR-7b', 'a log with no owner line stays where it is', fs.existsSync(path.join(unikit, 'MCP-RECHECK-NOTES.md')), true);
        assertEq('BR-7b', 'and it is named in one warning', skipped.lines.filter(line => line.includes('no "server:" line')).length, 1);
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }

    report('BR-7b', 'notes migration checks ran', passed - before, []);
});

// ── BR-9: the table of renamed skills ────────────────────────────────────────

await group('BR-9', async () => {
    const renames = await dist('core/skill-renames.js');
    const before = passed;

    assertEq('BR-9', 'the two skills of 3.0.0 are in the table',
        [renames.renamedTo('unikit-mcp-trap'), renames.renamedTo('unikit-mcp-audit'), renames.renamedTo('unikit-plan')],
        ['unikit-bridge-trap', 'unikit-bridge-audit', undefined]);
    assertEq('BR-9', 'names are renamed in place, in order, without duplicates',
        renames.renameSkillNames(['unikit', 'unikit-mcp-audit', 'unikit-bridge-audit', 'unikit-mcp-trap']),
        ['unikit', 'unikit-bridge-audit', 'unikit-bridge-trap']);
    assertEq('BR-9', 'a record keyed by skill name follows the table',
        renames.renameRecordKeys({ 'unikit-mcp-trap': 'skills/trap', 'unikit-commit': 'skills/c' }),
        { 'unikit-bridge-trap': 'skills/trap', 'unikit-commit': 'skills/c' });

    const manifest = {
        replaces: { 'skills/trap': 'unikit-mcp-trap', 'skills/c': 'unikit-commit' },
        injections: [
            { target: 'unikit-mcp-audit', targetType: 'skill', file: 'a.md' },
            { target: 'unikit-mcp-audit', targetType: 'subagent', file: 'b.md' },
        ],
    };
    const { result, lines } = captureWarnings(() => renames.renameManifestSkillNames(manifest, 'br9-label'));
    assertEq('BR-9', 'a manifest names the renamed skills under their new names, subagent targets untouched',
        [result.replaces, result.injections.map(injection => injection.target)],
        [{ 'skills/trap': 'unikit-bridge-trap', 'skills/c': 'unikit-commit' }, ['unikit-bridge-audit', 'unikit-mcp-audit']]);
    assertEq('BR-9', 'each renamed name is announced, once', lines.length, 2);
    assertEq('BR-9', 'reading the same manifest again does not announce it again',
        captureWarnings(() => renames.renameManifestSkillNames(manifest, 'br9-label')).lines.length, 0);

    assertEq('BR-9', 'unikit-devcontext is read as unikit-execute and the new name stays as it is',
        [renames.renamedTo('unikit-devcontext'), renames.renamedTo('unikit-execute')],
        ['unikit-execute', undefined]);
    assertEq('BR-9', 'a list that holds both names of that skill keeps one, in place',
        renames.renameSkillNames(['unikit', 'unikit-devcontext', 'unikit-execute']),
        ['unikit', 'unikit-execute']);
    const execManifest = {
        replaces: { 'skills/exec': 'unikit-devcontext' },
        injections: [{ target: 'unikit-devcontext', targetType: 'skill', file: 'a.md' }],
    };
    const execRun = captureWarnings(() => renames.renameManifestSkillNames(execManifest, 'br9-exec'));
    assertEq('BR-9', 'a manifest of the old name is read under the new one',
        [execRun.result.replaces, execRun.result.injections.map(injection => injection.target)],
        [{ 'skills/exec': 'unikit-execute' }, ['unikit-execute']]);
    assertEq('BR-9', 'the old name is announced once for that manifest', execRun.lines.length, 1);

    report('BR-9', 'skill rename checks ran', passed - before, []);
});

// ── BR-7c: the plan rewrite, without a disk ──────────────────────────────────

await group('BR-7c', async () => {
    const { rewritePlanText } = await dist('core/bridge-migrations/plans.js');
    const before = passed;

    const plan = [
        '# Plan', '', '## Settings', '- Testing: yes', '- Editor tasks: mcp', '',
        '## MCP Findings', '',
        '| id | area | confirm that | observed | evidence | from |',
        '|---|---|---|---|---|---|',
        '| F1 | rollback | the snapshot has files | 2026-08-18 | `x(a|b)` → `files=0` | task 2.3 |',
        '', '## Tasks', '- [ ] one', '',
    ].join('\n');
    const expected = [
        '# Plan', '', '## Settings', '- Testing: yes', '- Editor tasks: engine-bridge', '',
        '## Engine Bridge Findings', '',
        '| id | area | confirm that | observed | evidence | from | bridge |',
        '|---|---|---|---|---|---|---|',
        '| F1 | rollback | the snapshot has files | 2026-08-18 | `x(a|b)` → `files=0` | task 2.3 | unity-biome-mcp |',
        '', '## Tasks', '- [ ] one', '',
    ].join('\n');
    const rewritten = rewritePlanText(plan, 'unity-biome-mcp');
    assertEq('BR-7c', 'heading, setting and table are rewritten, a pipe inside backticks is not a cell', rewritten, expected);
    assertEq('BR-7c', 'a second pass writes nothing', rewritten === null ? null : rewritePlanText(rewritten, 'unity-biome-mcp'), null);

    const fenced = ['## Settings', '```', '- Editor tasks: mcp', '## MCP Findings', '```', ''].join('\n');
    assertEq('BR-7c', 'a fenced example is never rewritten', rewritePlanText(fenced, '—'), null);
    assertEq('BR-7c', 'other values of the setting and a plan with no findings are left alone',
        rewritePlanText('## Settings\n- Editor tasks: manual\n\n## Tasks\n- [ ] a\n', '—'), null);

    const crlf = plan.split('\n').join('\r\n');
    const crlfOut = rewritePlanText(crlf, '—');
    assertEq('BR-7c', 'CRLF is kept on every line', crlfOut !== null && crlfOut.split('\n').every(line => line === '' || line.endsWith('\r')), true);

    const spaced = ['## MCP Findings', '| id | from |', '| --- | --- |', '| F1 | t |', ''].join('\n');
    assertEq('BR-7c', 'a spaced separator is widened in its own style',
        rewritePlanText(spaced, '—'), ['## Engine Bridge Findings', '| id | from | bridge |', '| --- | --- | --- |', '| F1 | t | — |', ''].join('\n'));

    const already = ['## Engine Bridge Findings', '| id | bridge |', '|---|---|', '| F1 | x |', ''].join('\n');
    assertEq('BR-7c', 'a table that already has the column is not widened again', rewritePlanText(already, '—'), null);

    report('BR-7c', 'plan rewrite checks ran', passed - before, []);
});

// ── BR-10a / BR-12a: the new forms in the texts that own them ────────────────

await group('BR-10a', async () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const violations = [];
    let scanned = 0;

    const taskFormat = read('skills/unikit-plan/references/TASK-FORMAT.md');
    scanned++;
    if (!taskFormat.includes('| id | area | confirm that | observed | evidence | from | bridge |')) violations.push('TASK-FORMAT.md: the template has no seven-column header');
    if (!taskFormat.includes('**The 2.x form.**')) violations.push('TASK-FORMAT.md: the 2.x form is not described');

    for (const writer of [
        'skills/unikit-implement/SKILL.md', 'skills/unikit-fix/SKILL.md', 'skills/unikit-verify/SKILL.md',
        'subagents/unikit-implement-worker.md', 'subagents/unikit-implement-coordinator.md',
    ]) {
        scanned++;
        const text = read(writer);
        if (!text.includes('Engine Bridge Findings')) violations.push(`${writer}: does not name the section`);
        if (!/`bridge`/.test(text) && !text.includes('(`bridge` is')) violations.push(`${writer}: does not mention the bridge column`);
    }
    report('BR-10a', 'the format owner and the five writers carry the bridge column', scanned, violations);
});

// Task 20: the probe by the agent's settings file is gone from the readers, the console check is a reference.
await group('BR-10a', async () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const violations = [];
    let scanned = 0;

    for (const rel of [
        'skills/unikit-implement/SKILL.md', 'skills/unikit-plan/SKILL.md',
        'skills/unikit-plan/references/mode-fast.md', 'skills/unikit-plan/references/mode-full.md',
    ]) {
        scanned++;
        if (read(rel).includes('settings_file')) violations.push(`${rel}: still probes the settings file of the agent`);
    }

    scanned++;
    const implement = read('skills/unikit-implement/SKILL.md');
    if (!implement.includes('{{skills_dir}}/{{self_name}}/references/console-check.md')) violations.push('unikit-implement: Step 3.6 does not name references/console-check.md in the full form');
    if (!implement.includes('`engine-bridge` if `.unikit/system/engine-bridges/BRIDGES.md` lists at least one bridge, otherwise `manual`')) violations.push('unikit-implement: the default of Editor tasks is not read from BRIDGES.md');
    scanned++;
    if (!fs.existsSync(path.join(ROOT, 'skills/unikit-implement/references/console-check.md'))) violations.push('references/console-check.md does not exist');

    scanned++;
    if (!read('subagents/unikit-implement-worker.md').includes('- `bridges:` — the ids of the engine bridges')) violations.push('the worker does not return the bridges field');
    scanned++;
    if (!read('subagents/unikit-implement-coordinator.md').includes('Bridges used:')) violations.push('the coordinator does not report the bridges used');

    report('BR-10a', 'the executors read BRIDGES.md instead of probing a settings file and name their bridges', scanned, violations);
});

await group('BR-12a', async () => {
    const violations = [];
    let scanned = 0;
    for (const skill of ['unikit-bridge-trap', 'unikit-bridge-audit']) {
        scanned++;
        const text = fs.readFileSync(path.join(ROOT, 'skills', skill, 'SKILL.md'), 'utf8');
        const description = /description:\s*>-\n([\s\S]*?)\n[a-z-]+:/.exec(text)?.[1].replace(/\n\s*/g, ' ') ?? '';
        if (description.length === 0 || description.length > 1024) violations.push(`${skill}: description is ${description.length} characters`);
        if (/\b(Unity|Godot|Unreal)\b/.test(text)) violations.push(`${skill}: names an engine`);
        if (text.includes('.unikit/MCP-RECHECK-NOTES')) violations.push(`${skill}: still names the 2.x notes file`);
        if (/^server:|`server:`/m.test(text)) violations.push(`${skill}: still writes the 2.x header key`);
    }
    report('BR-12a', 'the two renamed skills carry no 2.x layout and stay engine-neutral', scanned, violations);
});

// ── BR-10b: the route ladder lives below the boundary of the layer A file, and only there ──

const LAZY_BOUNDARY_MARKER = '<!-- === LAZY-READ BOUNDARY === -->';
const LADDER_ANCHORS = [
    'The route ladder',
    'A dedicated route, bridge by bridge',
    'Engine code, bridge by bridge',
    'A marker and its delta come from one bridge',
    'A domain reload closes every bridge',
    'A bridge that does not answer stops itself, not the editor',
    'A method it names is a candidate, not a fact',
];

await group('BR-10b', async () => {
    const text = fs.readFileSync(path.join(ROOT, 'data', 'dev-principles.md'), 'utf8');
    const boundary = text.indexOf(LAZY_BOUNDARY_MARKER);
    const violations = [];
    if (boundary < 0) {
        fail('BR-10b', 'the lazy-read boundary marker is gone');
        return;
    }
    const above = text.slice(0, boundary);
    const below = text.slice(boundary);
    for (const anchor of LADDER_ANCHORS) {
        if (!below.includes(anchor)) violations.push(`below the boundary: "${anchor}" is missing`);
        if (above.includes(anchor)) violations.push(`above the boundary: "${anchor}" is read on every Bootstrap`);
    }
    for (const forbidden of ['engine MCP', 'Engine MCP', 'engine-MCP', 'engine_mcp_tool', 'engine-mcp']) {
        if (text.includes(forbidden)) violations.push(`the 2.x wording "${forbidden}" is still there`);
    }
    report('BR-10b', 'the route ladder and the cross-bridge rules sit below the boundary, with no 2.x wording', LADDER_ANCHORS.length, violations);
});

// ── BR-10c: the gate contract over several bridges ───────────────────────────

const GATE_NAMES = ['compilation', 'console', 'structure', 'references', 'tests', 'behaviour', 'visual'];
const GATE_ANCHORS = [
    'every bridge that was available',
    'Do not substitute a cheaper **class of evidence**',
    'Trying the same gate through the next bridge is not a substitution',
];

await group('BR-10c', async () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const verify = read('skills/unikit-verify/SKILL.md');
    const gates = read('skills/unikit-verify/references/bridge-gates.md');
    const violations = [];
    let scanned = 0;

    scanned++;
    if (!verify.includes('{{skills_dir}}/{{self_name}}/references/bridge-gates.md')) violations.push('SKILL.md: does not name references/bridge-gates.md in the full form');
    if (!verify.includes('GATE LIFTED')) violations.push('SKILL.md: the verdict GATE LIFTED is gone');
    if (!verify.includes('a verdict this skill produces')) violations.push('SKILL.md: does not say the verdict is produced by this skill');
    if (verify.includes('Do not substitute another tool')) violations.push('SKILL.md: still forbids the next bridge as a substitution');

    for (const anchor of GATE_ANCHORS) {
        scanned++;
        if (!gates.includes(anchor)) violations.push(`bridge-gates.md: "${anchor}" is missing`);
    }
    for (const name of GATE_NAMES) {
        scanned++;
        if (!gates.includes(name)) violations.push(`bridge-gates.md: the gate name "${name}" is missing`);
    }
    report('BR-10c', 'the gate contract runs over the bridges and keeps GATE LIFTED a verdict of verify', scanned, violations);
});

// ── BR-10d: the planner reads the union of the catalogs and never concludes from an incomplete one ──

await group('BR-10d', async () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const plan = read('skills/unikit-plan/SKILL.md');
    const step = plan.slice(plan.indexOf('### Step 4.6'), plan.indexOf('### Step 5:'));
    const violations = [];
    let scanned = 0;

    scanned++;
    if (step.length === 0 || !plan.includes('### Step 4.6')) violations.push('SKILL.md: Step 4.6 is not found');
    // The WARN line names a form the installed CLI does not accept (the card does not fit it), the INFO line every
    // other failure of the listing; both end in `this bridge is not read`, so each line is pinned by its own head.
    for (const anchor of ['A bridge that was not read makes the union incomplete', 'unknown is not no', '`catalog list` row', 'this bridge is not read',
        'The `Notes:` of its block in `BRIDGES.md`', 'WARN [plan] <bridge>: the CLI does not accept the catalog list form',
        'INFO [plan] <bridge>: the editor did not answer; this bridge is not read']) {
        scanned++;
        if (!step.includes(anchor)) violations.push(`Step 4.6: "${anchor}" is missing`);
    }
    for (const gone of ['CATALOG', '/unikit-bridge-docs']) {
        scanned++;
        if (step.includes(gone)) violations.push(`Step 4.6: still names "${gone}"`);
    }
    for (const forbidden of ['Bash(unity list', 'settings_file']) {
        scanned++;
        if (plan.includes(forbidden)) violations.push(`SKILL.md: still carries "${forbidden}"`);
    }
    for (const mode of ['mode-fast.md', 'mode-full.md']) {
        scanned++;
        const text = read(`skills/unikit-plan/references/${mode}`);
        if (!text.includes('Look for a configured engine bridge')) violations.push(`${mode}: the Editor mode step does not read BRIDGES.md`);
    }
    report('BR-10d', 'the planner reads the union of the bridge catalogs and treats an unread bridge as unknown', scanned, violations);
});

// ── BR-11: the bridge order is not in the config template any more ──

const DEV_PRINCIPLES_PATH = 'data/dev-principles.md';

await group('BR-11', async () => {
    const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const template = read('skills/unikit/references/config-template.yaml');
    const modeConfig = read('skills/unikit/references/mode-config.md');
    const violations = [];
    let scanned = 0;

    scanned++; if (template.includes('engine_bridges') || template.includes('Engine Bridge Settings')) violations.push('config-template.yaml: the bridge order block is still there');
    scanned++; if (modeConfig.includes('engine_bridges')) violations.push('mode-config.md: still names engine_bridges');
    scanned++; if (fs.existsSync(path.join(ROOT, 'skills/unikit/references/mode-bridge-order.md'))) violations.push('mode-bridge-order.md is still there');
    scanned++; if (!read(DEV_PRINCIPLES_PATH).includes('Bridges are tried in the order of `.unikit/bridges.yaml`')) violations.push('dev-principles.md: D3 does not name the order file');

    report('BR-11', 'the bridge order is in .unikit/bridges.yaml, in no config template, mode or skill', scanned, violations);
});

// ── BR-13: the settings file of an agent is still a template variable, although no base text asks for it ──

await group('BR-13', async () => {
    const { AGENT_REGISTRY } = await dist('core/agents.js');
    const { buildTemplateVars, processTemplate } = await dist('core/template.js');
    const violations = [];
    let scanned = 0;
    for (const agent of Object.values(AGENT_REGISTRY)) {
        if (typeof agent.settingsFile !== 'string') continue;
        scanned++;
        const rendered = processTemplate('{{settings_file}}', buildTemplateVars(agent));
        if (rendered !== agent.settingsFile) violations.push(`${agent.id}: {{settings_file}} renders to "${rendered}", expected "${agent.settingsFile}"`);
    }
    report('BR-13', 'every agent with a settings file renders it into extension text', scanned, violations);
});

// ── GV: one gate vocabulary across every engine rules tree ───────────────────
//
// The vocabulary is GATE_NAMES above (the one constant of the tests). `/unikit-verify` walks "one gate
// over the bridges", which only works when a gate of one bridge can be matched with the same gate of
// another, so every `verification.md` of every tree names its gates from that list and in its order.

const GATE_REACHABLE = ['yes', 'partly', 'no', 'unmeasured'];
const GATE_TABLE_HEADING = '## Gate calibration';
const GATE_TABLE_HEADER = ['gate', 'reachable', 'what proves it'];
const GATE_UNDECLARED_PHRASE = 'is not pre-declared here';
const GATE_NAMES_LINE_PREFIX = 'Every `verification.md` uses the same seven names:';
const OLD_GATE_PHRASES = ['structural gate', 'runtime gate', 'playtest', 'compile gate'];
const MIN_GATE_TREES = 6;
const MIN_RULES_TREE_FILES = 12;

// Every file below `dir`, as paths relative to ROOT with forward slashes.
function filesBelow(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...filesBelow(full));
        else out.push(path.relative(ROOT, full).split(path.sep).join('/'));
    }
    return out;
}

// The rules files of the catalog: engine-bridges/<engine>/rules/**.
function rulesTreeFiles() {
    const bridgesRoot = path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME);
    const files = [];
    for (const engine of fs.readdirSync(bridgesRoot, { withFileTypes: true })) {
        const rules = path.join(bridgesRoot, engine.name, 'rules');
        if (engine.isDirectory() && fs.existsSync(rules)) files.push(...filesBelow(rules));
    }
    return files;
}

// Cells of one table row; null for a line that is not a row.
function tableCells(line) {
    if (!line.startsWith('|')) return null;
    return line.replace(/^\||\|\s*$/g, '').split('|').map((cell) => cell.trim());
}

// The calibration table of one file: its rows with their line numbers, and the text after the table.
function parseGateTable(text) {
    const lines = text.split('\n');
    const start = lines.findIndex((line) => line.trim() === GATE_TABLE_HEADING);
    if (start < 0) return { rows: [], header: null, tail: '' };
    const rows = [];
    let header = null;
    let end = start + 1;
    for (let i = start + 1; i < lines.length; i++) {
        const cells = tableCells(lines[i]);
        if (cells === null) {
            if (rows.length > 0 || header !== null) { end = i; break; }
            continue;
        }
        end = i + 1;
        if (header === null) header = cells;
        else if (!/^-+$/.test(cells[0].replace(/:/g, ''))) rows.push({ line: i + 1, name: cells[0], reachable: cells[1] ?? '', proof: cells[2] ?? '' });
    }
    return { rows, header, tail: lines.slice(end).join('\n') };
}

const gateTrees = () => rulesTreeFiles().filter((file) => file.endsWith('/verification.md'));

await group('GV-1', async () => {
    const violations = [];
    const trees = gateTrees();
    for (const file of trees) {
        const { rows, header, tail } = parseGateTable(fs.readFileSync(path.join(ROOT, file), 'utf8'));
        if (header === null) { violations.push(`${file}: no "${GATE_TABLE_HEADING}" table`); continue; }
        if (header.join('|') !== GATE_TABLE_HEADER.join('|')) violations.push(`${file}: the table header is "${header.join(' | ')}", expected "${GATE_TABLE_HEADER.join(' | ')}"`);
        if (rows.length === 0) violations.push(`${file}: the calibration table has no rows`);
        const seen = new Set();
        for (const row of rows) {
            if (!GATE_NAMES.includes(row.name)) violations.push(`${file}:${row.line}: gate "${row.name}" is not in the vocabulary (${GATE_NAMES.join(' · ')})`);
            if (seen.has(row.name)) violations.push(`${file}:${row.line}: gate "${row.name}" appears twice`);
            seen.add(row.name);
            if (!GATE_REACHABLE.includes(row.reachable)) violations.push(`${file}:${row.line}: reachable "${row.reachable}" is not one of ${GATE_REACHABLE.join(' · ')}`);
        }
        if (!tail.includes(GATE_UNDECLARED_PHRASE)) violations.push(`${file}: the closing paragraph lost "${GATE_UNDECLARED_PHRASE}"`);
    }
    if (trees.length < MIN_GATE_TREES) violations.push(`only ${trees.length} verification.md files found, expected at least ${MIN_GATE_TREES}`);
    report('GV-1', 'every verification.md names its gates from the shared vocabulary, once each, with a known reachability', trees.length, violations);
});

await group('GV-2', async () => {
    const violations = [];
    const trees = gateTrees();
    for (const file of trees) {
        const { rows } = parseGateTable(fs.readFileSync(path.join(ROOT, file), 'utf8'));
        let previous = -1;
        for (const row of rows) {
            const at = GATE_NAMES.indexOf(row.name);
            if (at < 0) continue;
            if (at < previous) violations.push(`${file}:${row.line}: gate "${row.name}" comes after "${GATE_NAMES[previous]}", the vocabulary order is ${GATE_NAMES.join(' · ')}`);
            previous = Math.max(previous, at);
        }
    }
    report('GV-2', 'the rows of every verification.md follow the order of the vocabulary', trees.length, violations);
});

await group('GV-3', async () => {
    const violations = [];
    const files = rulesTreeFiles();
    for (const file of files) {
        const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
        lines.forEach((line, index) => {
            const lower = line.toLowerCase();
            for (const phrase of OLD_GATE_PHRASES) {
                if (lower.includes(phrase)) violations.push(`${file}:${index + 1}: the retired gate wording "${phrase}" (use ${GATE_NAMES.join(' · ')})`);
            }
        });
    }
    if (files.length < MIN_RULES_TREE_FILES) violations.push(`only ${files.length} files under engine-bridges/*/rules found, expected at least ${MIN_RULES_TREE_FILES}`);
    report('GV-3', 'no rules tree uses the retired gate names', files.length, violations);
});

await group('GV-4', async () => {
    const file = 'skills/unikit-verify/references/bridge-gates.md';
    const violations = [];
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const line = text.split('\n').find((candidate) => candidate.startsWith(GATE_NAMES_LINE_PREFIX));
    if (line === undefined) violations.push(`${file}: no line starting "${GATE_NAMES_LINE_PREFIX}"`);
    else {
        const listed = /`([^`]+)`/.exec(line.slice(GATE_NAMES_LINE_PREFIX.length));
        const names = listed === null ? [] : listed[1].split('·').map((name) => name.trim());
        if (names.join(' · ') !== GATE_NAMES.join(' · ')) violations.push(`${file}: lists "${names.join(' · ')}", the vocabulary is "${GATE_NAMES.join(' · ')}"`);
    }
    report('GV-4', 'bridge-gates.md lists the same seven gate names, in the same order, as the vocabulary', 1, violations);
});

// ── UT: the Unity CLI tree keeps what the measurements of the test calls added (2026-10-27) ──
//
// A test run through this bridge ends in ways that look alike in a table and are not: a play mode part started
// in the background under a success flag, a synchronous run lost to a timeout whose result is kept nowhere, a
// short form of the answer that keeps the count of failures and drops their text (the measurement of 2026-11-29
// replaced the one-summary-line default of the early betas). The tree says so in capability words (no command
// names). The word `tests` is not one of the 12 areas of a Check row (ED-14, RT-7), so the two rows are filed
// under `transport`.

const UNITY_CLI_TREE = 'engine-bridges/unity/rules/unity-cli';
const UT_TESTS_ROW_PHRASES = ['half result', 'started in the background', 'kept nowhere'];
const UT_CHECK_ROWS = [
    { id: 'transport-2', area: 'transport', phrases: ['in the background', 'keeps no result'] },
    { id: 'transport-3', area: 'transport', phrases: ['drops their text', 'a part started in the background'] },
];

await group('UT-1', async () => {
    const file = `${UNITY_CLI_TREE}/verification.md`;
    const violations = [];
    const rows = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').filter((line) => line.startsWith('| tests |'));
    if (rows.length !== 1) violations.push(`${file}: ${rows.length} rows start with "| tests |", expected exactly one`);
    else {
        for (const phrase of UT_TESTS_ROW_PHRASES) {
            if (!rows[0].includes(phrase)) violations.push(`${file}: the tests row lost "${phrase}"`);
        }
    }
    report('UT-1', 'the tests row of the Unity CLI calibration says that a part in the background is a half result and that a timed-out synchronous answer is kept nowhere', 1, violations);
});

await group('UT-2', async () => {
    const file = `${UNITY_CLI_TREE}/INDEX.md`;
    const violations = [];
    const rows = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').map(tableCells).filter((cells) => cells !== null);
    for (const wanted of UT_CHECK_ROWS) {
        const row = rows.find((cells) => cells[0] === wanted.id);
        if (row === undefined) { violations.push(`${file}: no Check row ${wanted.id}`); continue; }
        if (row[1] !== wanted.area) violations.push(`${file}: ${wanted.id} is filed under "${row[1]}", expected "${wanted.area}"`);
        for (const phrase of wanted.phrases) {
            if (!(row[2] ?? '').includes(phrase)) violations.push(`${file}: ${wanted.id} lost "${phrase}"`);
        }
    }
    report('UT-2', 'the Unity CLI Check table keeps the rows for a timed-out test call and for reading a test answer whole', UT_CHECK_ROWS.length, violations);
});

// ── UT-3: the Unity CLI tree follows the measurement of 2026-12-19 (CLI 1.4.0, package 1.2.0) ──
//
// Package 1.1.0 and later refuse a scene opened or created over an unsaved one (exit 6, nothing changed) and a test
// run with unsaved scenes (exit 2, no test runs): the modal save dialog measured on 2026-11-29 and 2026-12-05 is gone,
// and so are both of its outcomes (a person answering after 13 minutes, a run that cancelled itself), which the tree
// must no longer promise. The dry run of a creation answers success over unsaved scenes. A failed run waited for by
// the CLI answers an unknown error with no test in it; a call that meets the domain reload of a play mode change
// answers a lost connection after it ran; a package that observes test runs logs errors of its own; a queue of calls
// is not isolation (a compile of one client ended another client's queued run). Still pinned from 2026-11-29: the
// temporary scene of the test runner, the lane that lets a queued call wait as long as its own timeout allows, the
// compile answer that does not lag, and the filter that matches nothing. A file of the tree that is missing is a
// violation, not a skip.

const UT3_RETIRED = ['Scene(s) Have Been Modified', 'modal save dialog', 'cancel itself', 'until a person answers'];
const UT3_ROWS = [
    { id: 'scene-2', area: 'scene', phrases: ['refuses and changes nothing', 'dry run', "the user's answer"], retired: ['neither asks nor warns'] },
    { id: 'scene-4', area: 'scene', phrases: ["the user's answer", 'is refused and no test runs'], retired: [] },
    { id: 'scene-5', area: 'scene', phrases: ['temporary scene', 'right after the run answered'], retired: [] },
    { id: 'console-2', area: 'console', phrases: ['observe test runs'], retired: [] },
    { id: 'transport-3', area: 'transport', phrases: ['unknown error', 'from the status of the run'], retired: [] },
    { id: 'transport-4', area: 'transport', phrases: ['lost connection', 'the state was read'], retired: [] },
];
const UT3_LANE = ['as long as its own timeout allows', 'A queue is not isolation', 'ends that run with an error'];
const UT3_TESTS_ROW = ['matches nothing', 'is refused and no test runs', 'from the status of the run'];

await group('UT-3', async () => {
    const violations = [];
    let scanned = 0;
    const readTree = (name) => {
        scanned++;
        const file = `${UNITY_CLI_TREE}/${name}`;
        try {
            return fs.readFileSync(path.join(ROOT, file), 'utf8');
        } catch {
            violations.push(`${file}: not found`);
            return null;
        }
    };
    // The body of one `## ` section: from the line after its heading to the next `## ` heading; `null` without the heading.
    const sectionOf = (text, heading) => {
        const lines = text.split('\n');
        const start = lines.indexOf(heading);
        if (start < 0) return null;
        const rest = lines.slice(start + 1);
        const end = rest.findIndex((line) => line.startsWith('## '));
        return rest.slice(0, end < 0 ? rest.length : end).join('\n');
    };
    const indexFile = `${UNITY_CLI_TREE}/INDEX.md`;
    const verificationFile = `${UNITY_CLI_TREE}/verification.md`;
    const index = readTree('INDEX.md');
    const verification = readTree('verification.md');

    if (index !== null) {
        const rows = index.split('\n').map(tableCells).filter((cells) => cells !== null);
        for (const wanted of UT3_ROWS) {
            scanned++;
            const row = rows.find((cells) => cells[0] === wanted.id);
            if (row === undefined) { violations.push(`${indexFile}: no Check row ${wanted.id}`); continue; }
            if (row[1] !== wanted.area) violations.push(`${indexFile}: ${wanted.id} is filed under "${row[1]}", expected "${wanted.area}"`);
            for (const phrase of wanted.phrases) {
                if (!(row[2] ?? '').includes(phrase)) violations.push(`${indexFile}: ${wanted.id} lost "${phrase}"`);
            }
            for (const phrase of wanted.retired) {
                if ((row[2] ?? '').includes(phrase)) violations.push(`${indexFile}: ${wanted.id} still says "${phrase}"`);
            }
        }
        scanned++;
        const lane = sectionOf(index, '## Lane');
        if (lane === null) violations.push(`${indexFile}: no ## Lane section`);
        else {
            for (const phrase of UT3_LANE) {
                if (!lane.includes(phrase)) violations.push(`${indexFile}: ## Lane lost "${phrase}"`);
            }
            if (lane.includes('more than a minute')) violations.push(`${indexFile}: ## Lane still refuses a call after "more than a minute"`);
        }
        scanned++;
        const irreversible = sectionOf(index, '## Irreversible');
        if (irreversible === null) violations.push(`${indexFile}: no ## Irreversible section`);
        else {
            if (irreversible.includes('a test run on an unsaved scene')) violations.push(`${indexFile}: ## Irreversible still names "a test run on an unsaved scene" (package 1.1.0 and later refuse that run)`);
            if (!irreversible.includes('over its file')) violations.push(`${indexFile}: ## Irreversible lost "over its file" (a save writes every unsaved change of a scene)`);
        }
    }
    for (const [file, text] of [[indexFile, index], [verificationFile, verification]]) {
        if (text === null) continue;
        scanned++;
        if (text.includes('lags one compile behind')) violations.push(`${file}: still says the compilation-failed field "lags one compile behind"`);
        for (const phrase of UT3_RETIRED) {
            if (text.includes(phrase)) violations.push(`${file}: still says "${phrase}" (package 1.1.0 and later refuse the run; no save dialog opens)`);
        }
    }
    if (verification !== null) {
        scanned++;
        const tests = verification.split('\n').filter((line) => line.startsWith('| tests |'));
        if (tests.length !== 1) violations.push(`${verificationFile}: ${tests.length} rows start with "| tests |", expected exactly one`);
        else {
            for (const phrase of UT3_TESTS_ROW) {
                if (!tests[0].includes(phrase)) violations.push(`${verificationFile}: the tests row lost "${phrase}"`);
            }
        }
    }
    report('UT-3', 'the Unity CLI tree follows the measurement of 2026-12-19: refusals on unsaved scenes and no save dialog, the lost failures of a waited run, the lost connection of a reload, the observers of test runs, a queue that does not isolate', scanned, violations);
});

// ── BR-2b: the cli kind stays inside the points of the adapter ───────────────
//
// The readiness criterion of the cli adapter is mechanical (ADR-0004): it changes the five points
// of the adapter and nothing else. A source file that mentions the kind as a literal is either one
// of those points or a leak.

// The files that name the kind `cli` as a literal: the schema parsers and the adapter. Exactly these (second half below).
const CLI_KIND_POINTS = [
    'src/core/bridges/schema-fields.ts',
    'src/core/bridges/adapter-cli.ts',
    'src/core/mcp.ts',
    'src/core/mcp-schema.ts',
];
// `'cli'` with another meaning: the delivery column of the system-file registry ("written by the CLI").
const CLI_LITERAL_OTHER_MEANING = ['src/core/constants-template.ts'];

function sourceFiles(dir) {
    return filesBelow(path.join(ROOT, dir)).filter((file) => file.endsWith('.ts'));
}

await group('BR-2b', async () => {
    const violations = [];
    const files = sourceFiles('src');
    for (const file of files) {
        if (!fs.readFileSync(path.join(ROOT, file), 'utf8').includes("'cli'")) continue;
        if (CLI_KIND_POINTS.includes(file) || CLI_LITERAL_OTHER_MEANING.includes(file)) continue;
        violations.push(`cli kind leaked outside the adapter points: ${file}`);
    }
    report('BR-2b', "the literal 'cli' appears only in the adapter points", files.length, violations);
});

// ── BR-2d: a malformed cli entry is dropped or trimmed with a warning, never silently ──

await group('BR-2d', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const before = passed;
    const cliBlock = (patch = {}) => ({
        binary: 'tool',
        projectFlag: '--project-path',
        forms: { call: 'tool command --project-path "<project-root>" <command>' },
        ...patch,
    });
    const base = { key: 'c', code: 'c', fullName: 'C', shortName: 'C', is_engine: true, kind: 'cli', cli: cliBlock() };
    const parsed = (patch) => captureWarnings(() => parseMcpServerEntry({ ...base, ...patch }, '.', 'c.json'));

    const good = parsed({});
    assertEq('BR-2d', 'a cli entry without a config is accepted, with no warning and no config', [good.result?.kind, good.result?.config, good.lines.length], ['cli', undefined, 0]);
    assertEq('BR-2d', 'the shells default to Bash', good.result?.cli.shells, ['Bash']);

    const noBlock = parsed({ cli: undefined });
    assertEq('BR-2d', 'kind cli without a cli block drops the entry and says so', [noBlock.result, noBlock.lines.length > 0], [null, true]);

    const foreignForm = parsed({ cli: cliBlock({ forms: { call: 'tool command --project-path "<p>" <command>', groups: 'other groups --project-path "<p>"' } }) });
    assertEq('BR-2d', 'a form that does not begin with the binary is dropped, the entry survives',
        [foreignForm.result?.cli.forms.groups, foreignForm.result?.cli.forms.call !== undefined, foreignForm.lines.length], [undefined, true, 1]);
    assertEq('BR-2d', 'a call form that does not begin with the binary drops the entry',
        parsed({ cli: cliBlock({ forms: { call: 'other command --project-path "<p>"' } }) }).result, null);

    const noFlag = parsed({ cli: cliBlock({ forms: { call: 'tool command --project-path "<p>"', status: 'tool status', version: 'tool --version' } }) });
    assertEq('BR-2d', 'a form without the project flag is dropped, except the version probe',
        [noFlag.result?.cli.forms.status, noFlag.result?.cli.forms.version], [undefined, 'tool --version']);

    const withCheck = (availabilityCheck) => parsed({ cli: cliBlock({ availabilityCheck }) });
    const keptCheck = withCheck('run the short call first');
    assertEq('BR-2d', 'a non-empty cli.availabilityCheck is kept, with no warning',
        [keptCheck.result?.cli.availabilityCheck, keptCheck.lines.length], ['run the short call first', 0]);
    for (const [label, value] of [['a number', 12], ['an empty string', '']]) {
        const dropped = withCheck(value);
        assertEq('BR-2d', `a cli.availabilityCheck that is ${label} is dropped with exactly one warning, the entry survives`,
            [dropped.result?.cli !== undefined, dropped.result?.cli.availabilityCheck, dropped.lines.length, dropped.lines[0]?.includes('dropped cli.availabilityCheck in c.json') ?? false],
            [true, undefined, 1, true]);
    }

    assertEq('BR-2d', 'a binary with a path separator drops the entry', parsed({ cli: cliBlock({ binary: 'bin/tool' }) }).result, null);
    assertEq('BR-2d', 'a project flag that is not an option drops the entry', parsed({ cli: cliBlock({ projectFlag: 'project-path' }) }).result, null);

    const shells = parsed({ cli: cliBlock({ shells: ['Bash', 'Zsh', 'PowerShell', 'Bash'] }) });
    assertEq('BR-2d', 'shells keep the known names once, and announce the unknown one', [shells.result?.cli.shells, shells.lines.length], [['Bash', 'PowerShell'], 1]);

    const probe = parsed({ cli: cliBlock({ probes: { package: { file: '../up.json', path: ['a'] } } }) });
    assertEq('BR-2d', 'a package probe outside the project is dropped, the entry survives', [probe.result?.cli.probes, probe.lines.length], [undefined, 1]);
    const goodProbe = parsed({ cli: cliBlock({ probes: { package: { file: 'Packages/lock.json', path: ['dependencies', 'p', 'version'], fallback: { file: 'Packages/manifest.json', path: ['dependencies', 'p'] } } } }) });
    assertEq('BR-2d', 'a package probe with a fallback is kept whole', goodProbe.result?.cli.probes.package.fallback, { file: 'Packages/manifest.json', path: ['dependencies', 'p'] });

    const withConfig = parsed({ config: { command: 'x' } });
    assertEq('BR-2d', 'a config on a cli entry is ignored with a warning', [withConfig.result?.config, withConfig.lines.length], [undefined, 1]);

    const mcpWithCli = captureWarnings(() => parseMcpServerEntry({ key: 'm', code: 'm', fullName: 'M', shortName: 'M', is_engine: true, config: { command: 'x' }, cli: cliBlock() }, '.', 'm.json'));
    assertEq('BR-2d', 'a cli block on an mcp entry is ignored with a warning', [mcpWithCli.result?.cli, mcpWithCli.lines.length], [undefined, 1]);
    assertEq('BR-2d', 'an unknown kind drops the entry and says so', [parsed({ kind: 'bogus' }).result, parsed({ kind: 'bogus' }).lines.length > 0], [null, true]);

    const pattern = (versionPattern) => captureWarnings(() => parseMcpServerEntry({ ...base, detect: { binary: 'tool', versionPattern } }, '.', 'c.json'));
    assertEq('BR-2d', 'a version pattern with one capture group is kept', pattern('^v(\\d+)').result?.detect.versionPattern, '^v(\\d+)');
    assertEq('BR-2d', 'a version pattern with two groups, with none, or one that does not compile is dropped',
        [pattern('^(a)(b)').result?.detect.versionPattern, pattern('^abc').result?.detect.versionPattern, pattern('^(abc').result?.detect.versionPattern], [undefined, undefined, undefined]);

    report('BR-2d', 'negative cases of the cli entry ran', passed - before, []);
});

// ── BR-2c: the Unity CLI card keeps the forms that were measured, not the ones that were documented ──
//
// Measured on CLI 1.4.0 and package 1.2.0 on 2026-12-19; the floors moved there from CLI 1.1.0 and package 1.0.1
// because the card now needs what the older versions lack (ADR-0001 of that measurement): the ready form is
// `unity wait ready`, test runs wait through `--wait`, and an unsaved scene refuses a run instead of opening a save
// dialog. The whole-catalog command of the early betas is gone (1.0.0-beta.15), so the planner lists the catalog
// through `command --detail compact` and holds that grant and no broader one. A tsv listing with --quiet keeps its rows
// and gets a header built by the CLI; the call form asks for json, because ndjson with --quiet answers a failure with
// data: null; the package is installed and upgraded with --no-skill, or the CLI installs its own skill into the agent
// folders of the project. The package probe reads a project file (`pipeline list` takes no project path). These checks
// keep a later edit from walking back to a shape nobody measured.

const UNITY_CLI_CARD = 'engine-bridges/unity/unity-cli.json';
const MIN_CARD_CHECKS = 54;

await group('BR-2c', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const semver = (await import('semver')).default;
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };

    const raw = JSON.parse(fs.readFileSync(path.join(ROOT, UNITY_CLI_CARD), 'utf8'));
    const { result: entry, lines } = captureWarnings(() => parseMcpServerEntry(raw, path.dirname(path.join(ROOT, UNITY_CLI_CARD)), 'unity-cli.json'));
    check(entry !== null && lines.length === 0, `the card parses without a warning (${lines.join(' | ')})`);
    if (entry === null || !entry.cli) {
        report('BR-2c', 'the Unity CLI card keeps the measured forms', scanned, violations);
        return;
    }
    const { cli, requires, detect } = entry;
    const forms = Object.entries(cli.forms);

    check(entry.kind === 'cli' && entry.isEngine === true && entry.order === 1, 'the card is the first engine bridge of kind cli');
    check(forms.every(([, form]) => form.startsWith(`${cli.binary} `)), 'every form begins with the binary');
    check(forms.filter(([key]) => key !== 'version').every(([, form]) => form.includes('--project-path')), 'every form but the version probe carries --project-path');
    check(cli.shells.every(shell => shell === 'Bash' || shell === 'PowerShell'), 'the shells are Bash and PowerShell only');
    check(semver.valid(requires?.cli) !== null && semver.valid(requires?.package) !== null, 'the floors of the CLI and the package are full versions');
    check(semver.valid(requires?.cli) !== null && semver.valid(requires?.package) !== null && semver.gte(requires.cli, '1.4.0') && semver.gte(requires.package, '1.2.0'), 'the floors are the measured versions (CLI 1.4.0, package 1.2.0)');
    check(detect?.binary === cli.binary, 'the detected binary is the called binary');

    const verbs = Object.values(raw['allowed-tools']?.skills ?? {}).flat();
    check(verbs.every(verb => !verb.includes('*')), 'the grants are verbs, not masks');
    check(!verbs.some(verb => verb.startsWith('pipeline')), 'no grant for the pipeline verbs (install changes the project, list reads every open project of the machine)');
    check(forms.every(([, form]) => !form.includes('memory/code') && form === form.trim()), 'no form points into the rules memory or carries trailing space');

    const tsvForms = forms.filter(([, form]) => form.includes('--format tsv'));
    check(tsvForms.length > 0 && tsvForms.every(([, form]) => form.includes('--quiet')), 'every tsv form carries --quiet (the CLI builds the table with a header, stderr stays empty)');
    check(cli.forms.groups?.includes('--detail groups') === true && cli.forms.group !== undefined && !cli.forms.group.includes('--detail'), 'groups lists with --detail groups, group lists without --detail');
    check(cli.forms.compile?.includes('--timeout') === true && !cli.forms.compile.includes('--strict'), 'compile takes --timeout and not --strict');
    check(cli.forms.ready?.startsWith('unity wait ready ') === true && cli.forms.ready.includes('--timeout') && !cli.forms.ready.includes('--until-ready'), 'ready waits with unity wait ready and its own --timeout (CLI 1.4.0), not status --until-ready');
    check(cli.probes?.package !== undefined && !path.isAbsolute(cli.probes.package.file) && !cli.forms.status?.includes('pipeline list'), 'the package version is read from a project file, not asked of a command');
    check(typeof cli.forms.list === 'string' && cli.forms.list.startsWith('unity command --detail compact ')
        && cli.forms.list.includes('--format tsv') && cli.forms.list.includes('--quiet'), 'the planner has a whole-catalog listing form that begins with the words of its grant');
    const planner = raw['allowed-tools']?.skills?.['unikit-plan'];
    check(Array.isArray(planner) && planner.length === 1 && planner[0] === 'command --detail compact', 'the planner holds exactly the compact listing, never the whole command verb');
    check(cli.forms.tags !== undefined && cli.forms.tags.endsWith('--tags') && cli.forms.tag !== undefined && cli.forms.tag.endsWith('--tag <tag>'), 'tags lists with --tags, and tag takes the tag last');
    check(!cli.forms.tags?.includes('--detail') && !cli.forms.tag?.includes('--detail'), 'neither the tags form nor the tag form asks for a detail level');
    const notes = cli.notes ?? [];
    const noteHas = (...phrases) => notes.some(note => phrases.every(phrase => note.includes(phrase)));
    check(noteHas('answers with an empty result', 'the header row and no command under it'), 'a note says that a tag that is not in the listing answers empty (the header row only), without an error');
    check(noteHas('a group that is not in its listing answers exit 13'), 'a note says that a group that is not in the listing answers exit 13');
    // 2026-11-29, measured on CLI 1.1.0 and package 1.0.1: the json call form answers the command's own value,
    // and a failed test keeps its message and stack trace; ndjson with --quiet (and --result-only) answers a
    // failure with data: null. A call held by a modal dialog exits 18; exit 13 also answers a target the
    // editor could not resolve, and the call form gives the reason on stderr with no error code; a parameter
    // spelled other than its schema (hyphens in package 1.0.1) is refused with exit 2; the status form can
    // report STATUS_PIPELINE_LOAD_PENDING with exit 0.
    check(cli.forms.call?.includes('--format json') === true && cli.forms.call.includes('--quiet') && !cli.forms.call.includes('ndjson'),
        'the call form asks for json with --quiet, never ndjson');
    check(noteHas('data: null'), 'a note says why the call form keeps --format json (ndjson with --quiet answers a failure with data: null)');
    check(noteHas('STATUS_BLOCKED_BY_DIALOG', 'ready form'), 'a note says that STATUS_BLOCKED_BY_DIALOG after a compile is answered by the ready form again');
    check(noteHas('exits 18 with EDITOR_BLOCKED_BY_DIALOG'), 'a note says that a call held by a modal dialog exits 18');
    check(noteHas('exit 13 does not mean that the command is missing', 'no error code'), 'a note says that exit 13 also answers a target the editor could not resolve, and that the call form gives the reason on stderr with no error code');
    check(noteHas('Did you mean'), 'a note says that a parameter is written as its schema names it (another spelling is refused with exit 2)');
    check(noteHas('does not accept the form'), 'a note says what exit 2 of a listing means (the card does not fit the installed CLI)');
    check(noteHas('an error for the available when row'), 'a note says that STATUS_PIPELINE_LOAD_PENDING with exit 0 is an error for the available when row');
    check(noteHas('Measured on CLI 1.4.0 and package 1.2.0', 'detail parameter'), 'a note names the measured versions and asks to list the commands with a detail parameter again');
    check(!notes.some(note => note.includes('Never put --quiet') || note.includes('names no --format')), 'no note keeps the facts of the early betas (no --quiet on tsv, the summary-line default)');
    // 2026-12-05, CLI 1.3.0 with package 1.0.1, still valid on CLI 1.4.0 by the changelog: a call held by a modal dialog answers exit 18 with an envelope on stdout; while the dialog stays the status form answers exit 12 STATUS_ALL_UNREACHABLE and only a short call names the dialog. The notes say which of them were measured on the old versions.
    check(noteHas('measured on CLI 1.1.0 and 1.3.0 with package 1.0.1'), 'a note says which notes keep the measurement of CLI 1.1.0 and 1.3.0 with package 1.0.1');
    check(noteHas('exit 18', 'an envelope on stdout', 'EDITOR_BLOCKED_BY_DIALOG'), 'a note says that a call held by a modal dialog answers exit 18 with an envelope on stdout');
    check(noteHas('STATUS_ALL_UNREACHABLE', 'short call'), 'a note says that the status form answers STATUS_ALL_UNREACHABLE while a dialog stays and that a short call names it');
    check(!notes.some(note => note.includes('Scene(s) Have Been Modified') || note.includes('cancel itself')), 'no note keeps the save dialog of a test run on an unsaved scene (package 1.1.0 and later refuse the run)');
    check(typeof cli.availabilityCheck === 'string' && cli.availabilityCheck.includes('exit 12') && cli.availabilityCheck.includes('EDITOR_BLOCKED_BY_DIALOG'),
        'the card tells a held editor from a missing one before the bridge is taken for unavailable (cli.availabilityCheck: exit 12, then EDITOR_BLOCKED_BY_DIALOG)');
    // 2026-12-19, CLI 1.4.0 with package 1.2.0: tests wait through --wait; a timeout names the operation and the run goes
    // on; a failed run loses its tests (COMMAND_FAILED, Unknown error) until test status --detail failures reads them; an
    // unsaved scene refuses the run with exit 2; a call that meets the reload of a play mode change answers
    // EDITOR_CONNECTION_LOST after it ran; EDITOR_BUSY comes from the changelog only; the CLI prints its own messages in
    // the language of the system; an upgraded package runs only after a refresh; package 1.2.0 spells parameters with
    // hyphens; the compile form stays (--wait gives the errors as text); a large suite starts slowly; mayReloadDomain asks
    // for the ready form; the executors and the audit wait, /unikit and the planner do not.
    check(noteHas('--wait', 'WAIT_TIMEOUT', 'unity wait operation'), 'a note runs tests under --wait and follows a run that outlived it by its operation id');
    check(noteHas('COMMAND_FAILED', 'Unknown error', '--detail failures'), 'a note says that a failed run under --wait loses its tests and that test status --detail failures reads them');
    check(noteHas('refuses the run with exit 2', "the user's answer"), 'a note says that an unsaved scene refuses a test run with exit 2 and leaves the scene to the user');
    check(noteHas('EDITOR_CONNECTION_LOST', 'read the state'), 'a note says that a lost connection during a reload can hide a call that ran');
    check(noteHas('EDITOR_BUSY', 'not reproduced'), 'a note names exit 17 EDITOR_BUSY as a changelog fact that was not reproduced');
    check(noteHas('language of the system'), 'a note tells the cases apart by the exit and the code, not by the localized wording of the CLI');
    check(noteHas('old package', 'catalog'), 'a note says that an editor not refreshed after an upgrade answers ready on the old package, and that the catalog tells');
    check(noteHas('package 1.2.0 spells every name with hyphens'), 'a note names the parameter spelling of package 1.2.0');
    check(noteHas('compile', 'one line of text'), 'a note keeps the compile form because --wait gives the errors as one line of text');
    check(noteHas('starts slowly'), 'a note says that a large suite starts slowly');
    check(noteHas('mayReloadDomain', 'ready form'), 'a note sends a command whose schema may reload the domain to the ready form');
    check(noteHas('assembly definition', 'compilationFailed false', 'judge by failed'), 'a note says that an assembly definition that stops a compile answers compilationFailed false with message-only errors, so failed is the verdict');
    check(noteHas('refusal of the editor', 'under --wait', 'INVALID_COMMAND_ARGS', 'no error code'), 'the note on refusals says that under --wait a refusal of the editor arrives as an envelope with INVALID_COMMAND_ARGS');
    const skillVerbs = raw['allowed-tools']?.skills ?? {};
    check(['unikit-execute', 'unikit-implement', 'unikit-fix', 'unikit-verify', 'unikit-bridge-audit'].every(skill => (skillVerbs[skill] ?? []).includes('wait'))
        && !(skillVerbs.unikit ?? []).includes('wait') && !(skillVerbs['unikit-plan'] ?? []).includes('wait'),
        'the executors and the audit hold the wait verb (the ready form, wait operation), /unikit and the planner do not');
    const setupRuns = (entry.setup ?? []).map(line => line.run);
    const pipelineRuns = setupRuns.filter(run => run.includes('pipeline install') || run.includes('pipeline upgrade'));
    check(setupRuns.some(run => run.includes('pipeline install')) && setupRuns.some(run => run.includes('pipeline upgrade'))
        && pipelineRuns.every(run => run.includes('--no-skill')), 'the setup lines install and upgrade the package with --no-skill');
    check(setupRuns.some(run => run.includes('com.unity.test-framework')), 'a setup line says that the test commands need com.unity.test-framework (package 1.2.0 no longer brings it)');
    check(setupRuns.some(run => run.includes('1.4.0 or later') && run.includes('unity self-update')), 'the setup line of the CLI asks for 1.4.0 or later and names unity self-update');
    check(scanned >= MIN_CARD_CHECKS, `only ${scanned} checks ran, expected at least ${MIN_CARD_CHECKS}`);

    report('BR-2c', 'the Unity CLI card keeps the measured forms', scanned, violations);
});

// ── BR-W3: the real Unity catalog sorts the CLI first, and a fresh install still checks an MCP bridge ──

await group('BR-W3', async () => {
    const wizard = await dist('cli/wizard/prompts.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const discovered = await discoverMcpServers('unity');
    const bridges = [...discovered].filter(([, entry]) => entry.isEngine)
        .map(([fileId, entry]) => ({ fileId, fullName: entry.fullName, shortName: entry.fullName, isEngine: true, kind: entry.kind, order: entry.order }));

    assertEq('BR-W3', 'the catalog of unity lists the universal servers and the four bridges',
        [...discovered.keys()].sort(), ['context7', 'coplay-unity-mcp', 'github', 'playwright', 'unity-biome-cli', 'unity-biome-mcp', 'unity-cli']);
    assertEq('BR-W3', 'the bridges sort in the package order: the Unity CLI, the Biome CLI, the Biome MCP server, then Coplay',
        wizard.sortMcpChoices(bridges).map(bridge => bridge.fileId), ['unity-cli', 'unity-biome-cli', 'unity-biome-mcp', 'coplay-unity-mcp']);
    assertEq('BR-W3', 'a fresh Unity install checks only the CLI even without detection',
        [...wizard.defaultBridgeIds(bridges)], ['unity-cli']);
});

// ── BB / BT / BMT: the two Biome bridges after the measurements of 2026-11-29 (Biome 3.0.3) ──
//
// The command line of Biome reaches the plugin straight over TCP: 48 tools of its catalog exist only in the MCP
// server, the outcome is in the text, and nothing checks whose editor answered - so every form but the version probe
// ends with --port <port>, taken from the port file of this project. The targeted run #3 on the MCP path settled the
// table of failure classes. These checks keep a later edit from walking back to a shape nobody measured.
// (BMT, not BM: the BM-1…BM-5 family of test-skills.sh pins the balance measurements.)

const BIOME_CLI_CARD = 'engine-bridges/unity/unity-biome-cli.json';
const BIOME_CLI_TREE = 'engine-bridges/unity/rules/unity-biome-cli';
const BIOME_MCP_TREE = 'engine-bridges/unity/rules/unity-biome-mcp';
const BIOME_CLI_EXECUTOR_VERBS = ['call', 'list', 'describe', 'version'];
const BIOME_CLI_FORBIDDEN_VERBS = /^(batch|port|doctor|serve|shell)\b/;
const MIN_BIOME_CLI_CARD_CHECKS = 30;
const BIOME_MCP_CLASSES = {
    'false success': 'yes', 'eaten parameter': 'yes', 'catalog phantom': 'no', 'lying validator': 'no', 'fake rollback': 'no',
    'transport ambiguity': 'yes', 'opaque aggregate': 'no', 'stale read': 'yes', 'destructive default': 'yes',
};
const BIOME_CLI_CLASSES = ['false success', 'eaten parameter', 'catalog phantom', 'opaque aggregate', 'stale read', 'destructive default'];
const readRepoFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The body of one `## ` section: from the line after its heading to the next `## ` heading; null without the heading.
const sectionBody = (text, heading) => {
    const lines = text.split('\n');
    const start = lines.indexOf(heading);
    if (start < 0) return null;
    const rest = lines.slice(start + 1);
    const end = rest.findIndex((line) => line.startsWith('## '));
    return rest.slice(0, end < 0 ? rest.length : end).join('\n');
};
const tableRows = (text) => text.split('\n').map(tableCells).filter((cells) => cells !== null);
// The rows of a failure-class table or a check table, without the header and the separator row.
const bodyRows = (section) => tableRows(section ?? '').slice(2);

await group('BB-1', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const detect = await dist('core/bridges/detect.js');
    const semver = (await import('semver')).default;
    const what = 'the Unity Biome CLI card keeps the measured forms, the port slot and the narrow grants';
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };

    if (!fs.existsSync(path.join(ROOT, BIOME_CLI_CARD))) {
        report('BB-1', what, scanned, [`${BIOME_CLI_CARD} is missing: the guard has no object`]);
        return;
    }
    const raw = JSON.parse(readRepoFile(BIOME_CLI_CARD));
    const { result: entry, lines } = captureWarnings(() => parseMcpServerEntry(raw, path.dirname(path.join(ROOT, BIOME_CLI_CARD)), 'unity-biome-cli.json'));
    check(entry !== null && lines.length === 0, `the card parses without a warning (${lines.join(' | ')})`);
    if (entry === null || !entry.cli) {
        report('BB-1', what, scanned, violations);
        return;
    }
    const { cli, requires } = entry;
    const forms = Object.entries(cli.forms);

    check(entry.kind === 'cli' && entry.isEngine === true && entry.order === 2, 'the card is an engine bridge of kind cli, second in the package order');
    check(cli.binary === 'ubiome' && entry.code === 'ubiome' && entry.detect?.binary === 'ubiome', 'the binary, the code and the detected binary are ubiome');
    check(cli.projectFlag === '--port', 'the project flag is --port: the command line is addressed by the port of the editor, not by a path');
    check(forms.every(([, form]) => form.startsWith('ubiome ')), 'every form begins with the binary');
    check(forms.filter(([key]) => key !== 'version').every(([, form]) => form.endsWith(' --port <port>')), 'every form but the version probe ends with --port <port>, so the call keeps the words of its grant');
    check(cli.forms.version === 'ubiome version', 'the version probe is ubiome version');
    check(sameList(cli.shells, ['Bash', 'PowerShell']), 'the shells are Bash and PowerShell');
    check(cli.forms.status?.startsWith('ubiome call get_capabilities ') === true, 'the status form reads the capabilities (the plugin version and the protocol)');
    check(cli.forms.ready?.startsWith('ubiome call editor action=state ') === true, 'the ready form reads the editor state (compiling, playing, world_ready)');
    check(cli.forms.compile === 'ubiome call recompile --port <port>', 'the compile form is a recompile call with the port');
    check(cli.forms.list?.startsWith('ubiome list ') === true && cli.forms.schema?.startsWith('ubiome describe ') === true, 'the catalog is listed with list and one schema read with describe');
    check(forms.every(([, form]) => !form.includes('uvx') && !form.includes('MSYS_NO_PATHCONV') && !form.startsWith('ubiome batch')),
        'no form runs through uvx, carries MSYS_NO_PATHCONV or uses the batch subcommand (it loses its session after the first line)');
    check(semver.valid(requires?.cli) !== null && semver.gte(requires.cli, '3.0.3') && requires.engineVersion === '6000.0' && requires.package === undefined,
        'the floors are CLI 3.0.3 and engine 6000.0, with no package floor');
    check(cli.probes === undefined, 'a git package records a hash, not a version: no package probe');
    const unityCliRaw = JSON.parse(readRepoFile(UNITY_CLI_CARD));
    check(raw.detect?.projectVersionFile === unityCliRaw.detect?.projectVersionFile && raw.detect?.versionPattern === unityCliRaw.detect?.versionPattern,
        'without the project version the engine floor is unreadable and the bridge is never detected');

    const skills = raw['allowed-tools']?.skills ?? {};
    const verbs = Object.values(skills).flat();
    check(verbs.length > 0 && verbs.every((verb) => !verb.includes('*')), 'the grants are verbs, not masks');
    check(!verbs.some((verb) => BIOME_CLI_FORBIDDEN_VERBS.test(verb)), 'no grant for batch, port, doctor, serve or shell');
    for (const name of ['unikit-execute', 'unikit-implement', 'unikit-fix', 'unikit-verify']) {
        check(sameList(skills[name], BIOME_CLI_EXECUTOR_VERBS), `${name} holds exactly call, list, describe and version`);
    }
    check(sameList(skills['unikit-plan'], ['list', 'describe']), 'the planner reads the catalog only: list and describe');
    check(sameList(skills['unikit-bridge-audit'], ['call', 'version']), 'the audit holds call and version');
    check(sameList(skills['unikit'], ['version', 'call get_capabilities']), '/unikit holds the version probe and the status form only');
    check(skills['unikit-bridge-trap'] === undefined && Object.keys(raw['allowed-tools']?.agents ?? {}).length === 0, 'the trap skill and the subagents hold no grant');
    check(entry.docs?.context7 === '/german-krasnikov/unity-biome-mcp', 'the documentation library is the one of the Biome MCP server');

    const notes = cli.notes ?? [];
    const noteHas = (...phrases) => notes.some((note) => phrases.every((phrase) => note.includes(phrase)));
    for (const phrases of [
        ['newest by modification time', 'ProjectSettings/MCPSettings.json'],
        ['sorts first', 'does not name the project'],
        ['Exit 2', 'Exit 3', 'exits 0, whatever the editor did'],
        ['is a Python-only tool', 'next bridge in the order'],
        ['loses its session'],
        ['path=//', 'MSYS_NO_PATHCONV', 'PowerShell'],
        ['compiling:False', 'get_compile_errors'],
        ['get_test_run', '--follow', 'build_coherent'],
        ['connected', 'disconnected', 'Command failed'],
        ['plugin_version:', 'available when'],
        ['Measured on Unity Biome 3.0.3'],
    ]) {
        check(noteHas(...phrases), `a note carries ${phrases.map((phrase) => `"${phrase}"`).join(' and ')}`);
    }
    const setupRuns = (entry.setup ?? []).map((line) => line.run);
    check(setupRuns.some((run) => run.includes('uv tool install') && run.includes('#subdirectory=server') && run.includes('--force')),
        'a setup line installs the command line with uv tool install at the version of the package, and again with --force after an update');
    check(setupRuns.every((run) => !run.includes('uvx')), 'no setup line runs the command line through uvx (7 to 15 s a call)');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-1-'));
    try {
        const bin = path.join(dir, 'bin');
        fs.mkdirSync(bin);
        fs.writeFileSync(path.join(bin, 'ubiome.exe'), '');
        const projectWith = (version) => {
            const projectDir = path.join(dir, `project-${version}`);
            fs.mkdirSync(path.join(projectDir, 'ProjectSettings'), { recursive: true });
            fs.writeFileSync(path.join(projectDir, 'ProjectSettings', 'ProjectVersion.txt'), `m_EditorVersion: ${version}\n`);
            return projectDir;
        };
        const ctx = (projectDir, envPath) => ({ projectDir, env: { Path: envPath, PATHEXT: '.exe' }, platform: 'win32' });
        const unity6 = projectWith('6000.3.22f1');
        check(await detect.detectBridge(entry, ctx(unity6, bin)) === true, 'the binary on Path and a Unity 6 project: detected');
        check(await detect.detectBridge(entry, ctx(projectWith('2022.3.45f1'), bin)) === false, 'a project below the engine floor: not detected');
        check(await detect.detectBridge(entry, ctx(unity6, path.join(dir, 'nowhere'))) === false, 'no binary on Path: not detected');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }

    check(scanned >= MIN_BIOME_CLI_CARD_CHECKS, `only ${scanned} checks ran, expected at least ${MIN_BIOME_CLI_CARD_CHECKS}`);
    report('BB-1', what, scanned, violations);
});

await group('BT-1', async () => {
    const what = 'the Unity Biome CLI tree keeps what was measured through the command line';
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };
    const indexRel = `${BIOME_CLI_TREE}/INDEX.md`;
    const verificationRel = `${BIOME_CLI_TREE}/verification.md`;
    const missing = [indexRel, verificationRel].filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    if (missing.length > 0) {
        report('BT-1', what, scanned, missing.map((rel) => `${rel} is missing: the guard has no object`));
        return;
    }
    const index = readRepoFile(indexRel);
    const verification = readRepoFile(verificationRel);

    check(index.includes('/german-krasnikov/unity-biome-mcp'), 'INDEX.md names the documentation library of the card');
    const access = sectionBody(index, '## Access') ?? '';
    for (const phrase of ['There is no route for it here', 'the next bridge in the order', 'never in the exit code', 'port file']) {
        check(access.includes(phrase), `## Access says "${phrase}"`);
    }
    const classes = bodyRows(sectionBody(index, '## Live failure classes'));
    check(sameList(classes.map((cells) => cells[0]).sort(), [...BIOME_CLI_CLASSES].sort()), `the failure classes are the six measured through the command line (got ${classes.map((cells) => cells[0]).join(', ')})`);
    check(classes.length > 0 && classes.every((cells) => cells[1] === 'yes'), 'every class of the command line is a yes');

    const checks = new Map(bodyRows(sectionBody(index, '## Check')).map((cells) => [cells[0], cells]));
    const rowHas = (id, area, ...phrases) => {
        const cells = checks.get(id);
        check(cells !== undefined && cells[1] === area && phrases.every((phrase) => cells[2].includes(phrase)),
            `the check ${id} (${area}) says ${phrases.map((phrase) => `"${phrase}"`).join(' and ')}`);
    };
    rowHas('transport-1', 'transport', 'newest', 'refused connection');
    rowHas('scene-2', 'scene', 'two slashes', 'PowerShell');
    rowHas('compile-1', 'compile', 'answers at once');
    rowHas('compile-2', 'compile', 'compares the assemblies');
    rowHas('console-1', 'console', 'a connected and a disconnected line');
    rowHas('console-2', 'console', 'no read reports an overflow');
    rowHas('batch-1', 'batch', 'loses the rest');
    rowHas('batch-2', 'batch', 'missing reference');
    rowHas('visual-1', 'visual', 'newest file');
    rowHas('scene-1', 'scene', 'neither asks nor warns');

    const gates = new Map(parseGateTable(verification).rows.map((row) => [row.name, row]));
    check(gates.get('compilation')?.reachable === 'partly', 'compilation is partly reachable: no call compares the assemblies with the sources');
    const tests = gates.get('tests');
    check(tests?.reachable === 'yes' && tests.proof.includes('number of tests > 0') && tests.proof.includes("the user's answer"),
        'tests are reachable, require more than zero tests and leave an unsaved scene to the user');
    check(gates.get('behaviour')?.reachable === 'yes', 'behaviour is reachable: a scenario runs in Edit Mode and in Play Mode');
    check(gates.get('visual')?.reachable === 'partly' && gates.get('visual').proof.includes('newest file'), 'visual is partly reachable: the frame is the newest file, with no baseline');

    report('BT-1', what, scanned, violations);
});

await group('BMT-1', async () => {
    const what = 'the Biome MCP tree follows the targeted run #3 on 3.0.3';
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };
    const indexRel = `${BIOME_MCP_TREE}/INDEX.md`;
    const verificationRel = `${BIOME_MCP_TREE}/verification.md`;
    const missing = [indexRel, verificationRel].filter((rel) => !fs.existsSync(path.join(ROOT, rel)));
    if (missing.length > 0) {
        report('BMT-1', what, scanned, missing.map((rel) => `${rel} is missing: the guard has no object`));
        return;
    }
    const index = readRepoFile(indexRel);
    const verification = readRepoFile(verificationRel);

    const classSection = sectionBody(index, '## Live failure classes') ?? '';
    const classes = Object.fromEntries(bodyRows(classSection).map((cells) => [cells[0], cells[1]]));
    check(sameList(classes, BIOME_MCP_CLASSES), `the table of failure classes is the result of run #3 (got ${JSON.stringify(classes)})`);
    check(classSection.includes('A `no` means a targeted run'), 'the table says what a no means: the class was not reproduced, its detector still applies');

    const checks = new Map(bodyRows(sectionBody(index, '## Check')).map((cells) => [cells[0], cells]));
    const consoleOne = checks.get('console-1')?.[2] ?? '';
    check(consoleOne.includes('no read reports the overflow') && !consoleOne.includes('counting mode'), 'console-1: no read reports the overflow, in any mode');
    check((checks.get('scene-1')?.[2] ?? '').includes('opening or creating a scene'), 'scene-1 covers opening a scene as well as creating one');
    const transportThree = checks.get('transport-3');
    check(transportThree !== undefined && transportThree[1] === 'transport' && transportThree[2].includes('port file') && transportThree[2].includes('status'),
        'transport-3: the port the server names in its status is the port of the port file of this project');
    check((checks.get('ui-1')?.[2] ?? '').includes('within its scroll rect'), 'ui-1 checks that the viewport lies within its scroll rect');

    const gates = new Map(parseGateTable(verification).rows.map((row) => [row.name, row]));
    const behaviour = gates.get('behaviour');
    check(behaviour?.reachable === 'yes' && !behaviour.proof.includes('does not start in this version') && behaviour.proof.includes('domain reload'),
        'behaviour is reachable, and the first call after entering Play Mode waits for the domain reload');
    check((gates.get('tests')?.proof ?? '').includes("the user's answer"), 'the tests row leaves an unsaved scene to the user');

    report('BMT-1', what, scanned, violations);
});

// ── BR-5b / BR-5c / BR-5d: the grants of a command-line bridge, and the removal that owns them ──

await group('BR-5b', async () => {
    const { getBridgeAdapter } = await dist('core/bridges/adapter.js');
    const { collectManagedGrantPrefixes } = await dist('core/bridges/grants.js');
    const { discoverMcpServers, collectMcpRules } = await dist('core/mcp.js');
    const adapter = getBridgeAdapter('cli');
    const cliEntry = (shells) => ({ key: 't', code: 't', kind: 'cli', isEngine: true, fullName: 'T', shortName: 'T', cli: { binary: 'tool', projectFlag: '--project-path', shells, forms: { call: 'tool command --project-path x' } } });

    assertEq('BR-5b', 'a command-line bridge is not registered in the settings file', adapter.registersInSettings, false);
    assertEq('BR-5b', 'a verb becomes a narrow pattern per shell, with no mask on the verb itself',
        adapter.grantEntries(cliEntry(['Bash']), ['command', 'self-update --check']), ['Bash(tool command *)', 'Bash(tool self-update --check *)']);
    assertEq('BR-5b', 'two shells give two patterns per verb, one shell after the other',
        adapter.grantEntries(cliEntry(['Bash', 'PowerShell']), ['command', 'self-update --check']),
        ['Bash(tool command *)', 'PowerShell(tool command *)', 'Bash(tool self-update --check *)', 'PowerShell(tool self-update --check *)']);
    assertEq('BR-5b', 'the managed prefixes are the heads of the patterns, one per shell',
        adapter.managedGrantPrefixes(cliEntry(['Bash', 'PowerShell'])), ['Bash(tool ', 'PowerShell(tool ']);
    const wildcard = captureWarnings(() => adapter.grantEntries(cliEntry(['Bash']), ['*', 'status']));
    assertEq('BR-5b', 'a wildcard is not a verb: nothing is written for it, and it is announced', [wildcard.result, wildcard.lines.length], [['Bash(tool status *)'], 1]);

    const discovered = await discoverMcpServers('unity');
    const prefixes = collectManagedGrantPrefixes(discovered);
    assertEq('BR-5b', 'the managed prefixes of the Unity catalog hold the MCP prefix and both shells of the CLI, and nothing hand-written',
        [prefixes.includes('mcp__'), prefixes.includes('Bash(unity '), prefixes.includes('PowerShell(unity '), prefixes.includes('Bash(git ')], [true, true, true, false]);

    const rules = collectMcpRules(discovered, ['unity-cli', 'unity-biome-mcp']);
    assertEq('BR-5b', 'the CLI grants reach the executors and the planner, the MCP grants sit beside them',
        [rules.skills['unikit-implement'].includes('Bash(unity command *)'), rules.skills['unikit-implement'].includes('PowerShell(unity recompile *)'),
            rules.skills['unikit-implement'].some(entry => entry.startsWith('mcp__unity-biome-mcp__')), rules.skills['unikit-plan'].includes('Bash(unity command --detail compact *)')],
        [true, true, true, true]);
});

await group('BR-5c', async () => {
    const { injectToolsIntoSkillFrontmatter } = await dist('core/mcp.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'br-5c-'));
    try {
        const file = path.join(dir, 'SKILL.md');
        fs.writeFileSync(file, ['---', 'name: demo', 'allowed-tools:', '  - Read', '  - Bash(git *)', '  - Bash(unity command *)', '  - Bash(unity recompile *)', '  - mcp__old__*', '---', 'body', ''].join('\n'));
        const managed = ['mcp__', 'Bash(unity '];

        assertEq('BR-5c', 'the first sync reports a rewrite', await injectToolsIntoSkillFrontmatter(file, ['Bash(unity command *)'], managed), true);
        const lines = fs.readFileSync(file, 'utf8').split('\n');
        assertEq('BR-5c', 'a managed entry that is no longer granted is removed, hand-written ones and the order stay',
            lines.slice(lines.indexOf('allowed-tools:') + 1, lines.indexOf('---', 1)), ['  - Read', '  - Bash(git *)', '  - Bash(unity command *)']);
        const settled = fs.readFileSync(file, 'utf8');
        assertEq('BR-5c', 'a second sync writes nothing', [await injectToolsIntoSkillFrontmatter(file, ['Bash(unity command *)'], managed), fs.readFileSync(file, 'utf8') === settled], [false, true]);

        assertEq('BR-5c', 'without the CLI prefix named, an entry of the CLI is left alone',
            [await injectToolsIntoSkillFrontmatter(file, [], ['mcp__']), fs.readFileSync(file, 'utf8').includes('Bash(unity command *)')], [false, true]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

await group('BR-5d', async () => {
    // The removal treats every entry that starts with a managed prefix as the installer's own, so a
    // hand-written one in a source skill or subagent would be removed at the next narrowing.
    const violations = [];
    let scanned = 0;
    const binaries = new Set();
    for (const file of filesBelow(path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME)).filter((rel) => rel.endsWith('.json') && !rel.includes('/rules/'))) {
        const card = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
        if (card.kind === 'cli' && typeof card.cli?.binary === 'string') binaries.add(card.cli.binary);
    }
    if (binaries.size < 2) violations.push('fewer than two command-line bridges in the catalog: the guard lost its object');
    const heads = [...binaries].flatMap((binary) => [`Bash(${binary}`, `PowerShell(${binary}`]);
    const sources = [
        ...filesBelow(path.join(ROOT, 'skills')).filter((file) => file.endsWith('/SKILL.md')),
        ...filesBelow(path.join(ROOT, 'subagents')).filter((file) => file.endsWith('.md')),
    ];
    for (const file of sources) {
        scanned++;
        const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
        for (const head of heads) {
            if (text.includes(head)) violations.push(`${file}: a hand-written "${head}" entry would be treated as installer-owned`);
        }
    }
    report('BR-5d', 'no source skill or subagent carries a hand-written command-line grant of any cli bridge', scanned, violations);
});

// ── BR-D: detection of a bridge, the pre-selection it drives, and the preparation lines ──
//
// Detection reads PATH and a file of the project and runs nothing. The platform is a parameter of the
// context, so the Windows lookup (PATHEXT, `Path`) is checked on any host; the POSIX lookup needs a PATH
// delimiter that a Windows path does not contain, so it runs only on a host that is not Windows.

await group('BR-D', async () => {
    const detect = await dist('core/bridges/detect.js');
    const summary = await dist('core/bridges/summary.js');
    const wizard = await dist('cli/wizard/prompts.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const before = passed;
    const dirs = [];
    const tmp = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); dirs.push(dir); return dir; };
    try {
        const bin = tmp('br-d-bin-');
        const marker = path.join(bin, 'was-executed.txt');
        fs.writeFileSync(path.join(bin, 'unity.exe'), `echo run > "${marker}"\n`);
        const winCtx = (envPath, extra = {}) => ({ projectDir: bin, env: { Path: envPath, PATHEXT: '.com;.exe;.bat', ...extra }, platform: 'win32' });

        // Match PATHEXT in the fixture too: a simulated Windows context does not make a Linux host's file system case-insensitive.
        assertEq('BR-D1', 'on Windows the binary is found through PATHEXT, in a variable spelled Path',
            (await detect.findBinaryOnPath('unity', winCtx(`${path.join(bin, 'nowhere')};${bin}`)))?.toLowerCase(), path.join(bin, 'unity.exe').toLowerCase());
        assertEq('BR-D1', 'a PATH without the binary finds nothing', await detect.findBinaryOnPath('unity', winCtx(path.join(bin, 'nowhere'))), null);
        assertEq('BR-D1', 'a folder named like the binary is not the binary',
            (fs.mkdirSync(path.join(bin, 'other.exe')), await detect.findBinaryOnPath('other', winCtx(bin))), null);
        assertEq('BR-D1', 'finding the binary does not execute it', fs.existsSync(marker), false);
        if (process.platform !== 'win32') {
            fs.writeFileSync(path.join(bin, 'unity'), '#!/bin/sh\n');
            assertEq('BR-D1', 'on POSIX the bare name is found in a colon-separated PATH',
                await detect.findBinaryOnPath('unity', { projectDir: bin, env: { PATH: `/nonexistent:${bin}` }, platform: 'linux' }), path.join(bin, 'unity'));
        }

        for (const [found, floor, expected] of [
            ['6000.0.23', '6000.3', false], ['6000.3.0', '6000.3', true], ['6000.3.1f1', '6000.3', true],
            ['6000.10', '6000.3', true], ['2021.3.45', '6000.3', false], ['6000', '6000.0', true], ['6000.0.77', '6000.0', true],
        ]) {
            assertEq('BR-D2', `${found} against the floor ${floor}`, detect.versionAtLeast(found, floor), expected);
        }

        const discovered = await discoverMcpServers('unity');
        const card = discovered.get('unity-cli');
        const projectWith = (versionLine) => {
            const dir = tmp('br-d-project-');
            if (versionLine !== null) {
                fs.mkdirSync(path.join(dir, 'ProjectSettings'));
                fs.writeFileSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'), `${versionLine}\nm_EditorVersionWithRevision: 6000.3.2f1 (abcdef)\n`);
            }
            return dir;
        };
        const versionOf = (dir) => detect.readProjectEngineVersion(card, { projectDir: dir, env: {}, platform: 'win32' });
        assertEq('BR-D3', 'the version is the first capture group of the card pattern, without the build suffix', await versionOf(projectWith('m_EditorVersion: 6000.3.2f1')), '6000.3.2');
        assertEq('BR-D3', 'a project without the version file has no version', await versionOf(projectWith(null)), null);
        assertEq('BR-D3', 'an entry without a pattern has no version', await detect.readProjectEngineVersion({ ...card, detect: { binary: 'unity' } }, { projectDir: bin, env: {}, platform: 'win32' }), null);

        const onPath = path.join(bin);
        const ctxFor = (dir, hasBinary) => ({ projectDir: dir, env: { Path: hasBinary ? onPath : path.join(bin, 'nowhere'), PATHEXT: '.exe' }, platform: 'win32' });
        const high = projectWith('m_EditorVersion: 6000.3.22f1');
        const floorEdge = projectWith('m_EditorVersion: 6000.0.77f1');
        const low = projectWith('m_EditorVersion: 2022.3.45f1');
        assertEq('BR-D4', 'the binary found and the version at the floor: detected',
            [await detect.detectBridge(card, ctxFor(high, true)), await detect.detectBridge(card, ctxFor(floorEdge, true))], [true, true]);
        assertEq('BR-D4', 'the binary found but the version below the floor: not detected', await detect.detectBridge(card, ctxFor(low, true)), false);
        assertEq('BR-D4', 'the version fine but no binary: not detected', await detect.detectBridge(card, ctxFor(high, false)), false);
        assertEq('BR-D4', 'neither: not detected', await detect.detectBridge(card, ctxFor(low, false)), false);
        assertEq('BR-D4', 'no version file at all: not detected, nothing thrown', await detect.detectBridge(card, ctxFor(projectWith(null), true)), false);
        assertEq('BR-D4', 'an MCP bridge, which declares no detection, is never detected', await detect.detectBridge(discovered.get('unity-biome-mcp'), ctxFor(high, true)), false);

        const choices = [...discovered].filter(([, entry]) => entry.isEngine)
            .map(([fileId, entry]) => ({ fileId, fullName: entry.fullName, shortName: entry.fullName, isEngine: true, kind: entry.kind, order: entry.order }));
        assertEq('BR-D5', 'the CLI is the only default bridge regardless of detection',
            [...wizard.defaultBridgeIds(choices)], ['unity-cli']);

        const both = summary.getBridgeSetupLines(discovered, ['unity-biome-mcp', 'unity-cli'], high);
        assertEq('BR-D6', 'the CLI block opens with its floors', both[0].startsWith('Unity CLI') && both[0].includes('requires: CLI >= 1.4.0; package >= 1.2.0; engine >= 6000.0'), true);
        assertEq('BR-D6', 'the three setup lines follow, with who performs each',
            both.slice(1, 4).map(line => /^\s*(\[[a-z ]+\])/.exec(line)?.[1]), ['[you]', '[asks first]', '[you]']);
        assertEq('BR-D6', 'the project slot is filled with the root only when it is an engine project',
            [both[2].includes('<project-root>'), both[2].includes(high)], [false, true]);
        assertEq('BR-D6', 'a folder that is not an engine project gets the placeholder for the user to fill',
            summary.getBridgeSetupLines(discovered, ['unity-cli'], bin)[2].includes('<your engine project root>'), true);
        assertEq('BR-D6', 'two bridges end with the package order and where to edit it',
            both.at(-1), 'Order: unity-cli > unity-biome-mcp (package default). Edit the list in .unikit/bridges.yaml to change it.');
        assertEq('BR-D6', 'one bridge prints no order line', summary.getBridgeSetupLines(discovered, ['unity-cli'], high).some(line => line.startsWith('Order:')), false);
        assertEq('BR-D6', 'nothing selected prints nothing', summary.getBridgeSetupLines(discovered, [], high), []);
    } finally {
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    }
    report('BR-D', 'detection, pre-selection and preparation-line checks ran', passed - before, []);
});

// ── BR-3c / BR-3d: the block of a command-line bridge, and the section of the bridges not selected ──

await group('BR-3c', async () => {
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const discovered = await discoverMcpServers('unity');
    const ids = ['unity-cli', 'unity-biome-mcp', 'coplay-unity-mcp'];
    const render = (settingsFiles = ['.mcp.json', '.cursor/mcp.json']) => renderBridgesManifest({
        engineId: 'unity',
        bridges: ids.map(fileId => ({ fileId, entry: discovered.get(fileId), hasRulesTree: true })),
        unselected: [],
        settingsFiles,
    });
    const text = render();
    const lines = text.split('\n');
    const card = discovered.get('unity-cli');
    // The lines of one block: from the line after its `## <id>` heading to the next `## ` heading.
    const blockOf = (id) => {
        const rest = lines.slice(lines.indexOf(`## ${id}`) + 1);
        const end = rest.findIndex(line => line.startsWith('## '));
        return rest.slice(0, end < 0 ? rest.length : end);
    };
    // The rows of the `field | value` table of a block, its header and its rule skipped.
    const fieldRows = (block) => {
        const rows = [];
        for (let i = block.indexOf('| field | value |') + 2; i < block.length && block[i].startsWith('| '); i++) rows.push(block[i]);
        return rows;
    };
    const rowOf = (rows, field) => rows.find(row => row.startsWith(`| ${field} | `)) ?? '';
    const block = blockOf('unity-cli');
    const rows = fieldRows(block);
    const biome = fieldRows(blockOf('unity-biome-mcp'));
    const coplay = fieldRows(blockOf('coplay-unity-mcp'));

    assertEq('BR-3c', 'the default order table puts the CLI first and numbers the bridges',
        text.includes('\n| 1 | unity-cli | cli |\n| 2 | unity-biome-mcp | mcp |\n| 3 | coplay-unity-mcp | mcp |\n'), true);
    assertEq('BR-3c', 'the blocks come in the package order', lines.filter(line => line.startsWith('## ')), ['## unity-cli', '## unity-biome-mcp', '## coplay-unity-mcp']);
    assertEq('BR-3c', 'the fields of the block, in the order the readers rely on', rows.map(row => row.slice(2, row.indexOf(' |'))),
        ['kind', 'call', 'catalog groups', 'catalog group', 'catalog tags', 'catalog tag', 'catalog search', 'catalog list', 'schema of one command', 'compile', 'status', 'ready',
            'probe version', 'probe package', 'floor', 'available when', 'rules', 'verification', 'guide', 'notes', 'context7']);
    assertEq('BR-3c', 'the block points to the rules tree and the gate calibration of the bridge',
        [rows.includes('| rules | .unikit/system/engine-bridges/unity-cli/INDEX.md |'), rows.includes('| verification | .unikit/system/engine-bridges/unity-cli/verification.md |')], [true, true]);
    assertEq('BR-3c', 'the call form is printed as the card has it', rowOf(rows, 'call'), `| call | \`${card.cli.forms.call}\` |`);
    assertEq('BR-3c', 'every form that addresses a project carries --project-path',
        rows.filter(row => /^\| (call|catalog [a-z]+|schema of one command|compile|status|ready) \|/.test(row)).every(row => row.includes('--project-path')), true);
    assertEq('BR-3c', 'the floor names the CLI, the package and the engine',
        rows.includes('| floor | CLI >= 1.4.0; package >= 1.2.0; engine >= 6000.0 |'), true);
    const packageProbe = rowOf(rows, 'probe package');
    assertEq('BR-3c', 'the package probe reads Packages/packages-lock.json and falls back to Packages/manifest.json',
        [packageProbe.includes('read `Packages/packages-lock.json`'), packageProbe.includes('read `Packages/manifest.json`'), /\bunity\s/.test(packageProbe)], [true, true, false]);
    // The `available when` row: the shared condition, the version floor when the card probes the version against one,
    // and the card's own `cli.availabilityCheck` behind `; ` when it has one.
    const availableWhen = 'the status form answers without an error';
    const floored = `${availableWhen} and the version probe is at or above the floor`;
    const soloRows = (fileId, entry) => {
        const solo = renderBridgesManifest({ engineId: 'unity', bridges: [{ fileId, entry, hasRulesTree: false }], unselected: [], settingsFiles: ['.mcp.json'] }).split('\n');
        // fieldRows stops at the first line after the table, so the rest of the file needs no cut.
        return fieldRows(solo.slice(solo.indexOf(`## ${fileId}`) + 1));
    };
    assertEq('BR-3c', 'availability names the floor and then the check of the card (unity-cli)',
        [typeof card.cli.availabilityCheck, rowOf(rows, 'available when')], ['string', `| available when | ${floored}; ${card.cli.availabilityCheck} |`]);
    const biomeCli = discovered.get('unity-biome-cli');
    assertEq('BR-3c', 'a card without availabilityCheck keeps the row as it was (unity-biome-cli)',
        [biomeCli !== undefined, biomeCli?.cli?.availabilityCheck, rowOf(biomeCli ? soloRows('unity-biome-cli', biomeCli) : [], 'available when')],
        [true, undefined, `| available when | ${floored} |`]);
    const unfloored = { ...card, key: 'tool-cli', code: 'tool', requires: undefined, cli: { ...card.cli, availabilityCheck: 'run the short call first' } };
    assertEq('BR-3c', 'a card with availabilityCheck and no CLI floor prints the shared condition and then the check',
        rowOf(soloRows('tool-cli', unfloored), 'available when'), `| available when | ${availableWhen}; run the short call first |`);
    const afterNotes = block.slice(block.indexOf('Notes:') + 1);
    assertEq('BR-3c', 'every note of the card is printed under Notes:', afterNotes.slice(0, afterNotes.indexOf('')).length, card.cli.notes.length);
    assertEq('BR-3c', 'the preparation is a table that says who performs each line',
        [block.includes('| who | what to do |'), block.some(line => line.startsWith('| agent, confirm first | '))], [true, true]);
    assertEq('BR-3c', 'the same input renders the same text', render(), text);
    assertEq('BR-3c', 'an MCP block has no package probe, no floor and no catalog forms',
        [...biome, ...coplay].some(row => /^\| (probe package|floor|catalog (list|tags|tag|groups|group|search)) \|/.test(row)), false);
    assertEq('BR-3c', 'the tags and the tag forms are the card forms, the tag form takes the tag last',
        [rowOf(rows, 'catalog tags').endsWith('--tags` |'), rowOf(rows, 'catalog tag').endsWith('--tag <tag>` |')], [true, true]);
    assertEq('BR-3c', 'the Biome block reads its version from the settings files, the Coplay block has no version probe',
        [rowOf(biome, 'probe version').includes('(`.mcp.json`, `.cursor/mcp.json`)'), rowOf(biome, 'probe version').includes('@v(\\d[^#\\s]*)'), rowOf(coplay, 'probe version')], [true, true, '']);
});

await group('BR-3d', async () => {
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const { installEngineBridges, readPreviousBridgeSet } = await dist('core/installer/engine-bridges.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const discovered = await discoverMcpServers('unity');
    const project = tempProject('br-3d-');
    const manifestOf = () => fs.readFileSync(path.join(project, '.unikit', 'system', 'engine-bridges', 'BRIDGES.md'), 'utf8');
    try {
        await installEngineBridges(project, 'unity', discovered, ['unity-biome-mcp']);
        const text = manifestOf();
        assertEq('BR-3d', 'with only Biome selected the CLI is listed as not selected, with its probe',
            text.includes('## Not selected\n\n| bridge | name | probe |\n|---|---|---|\n| unity-cli | Unity CLI (Unity 6000.0+, needs the com.unity.pipeline package) | `unity --version` |\n'), true);
        assertEq('BR-3d', 'the Biome command line, which has a probe, is listed beside the Unity CLI', text.includes('| unity-biome-cli | Unity Biome CLI (Unity 6000.0+, the command line of Unity Biome MCP) | `ubiome version` |\n'), true);
        assertEq('BR-3d', 'a bridge without a probe (Coplay) is not listed', text.includes('| coplay-unity-mcp |'), false);
        assertEq('BR-3d', 'the section is not read as a bridge', await readPreviousBridgeSet(project), ['unity-biome-mcp']);

        await installEngineBridges(project, 'unity', discovered, ['unity-biome-mcp', 'coplay-unity-mcp', 'unity-cli', 'unity-biome-cli']);
        assertEq('BR-3d', 'with every bridge selected there is no such section', manifestOf().includes('## Not selected'), false);
        assertEq('BR-3d', 'the previous set holds all four, in file order', await readPreviousBridgeSet(project), ['unity-cli', 'unity-biome-cli', 'unity-biome-mcp', 'coplay-unity-mcp']);

        await installEngineBridges(project, 'unity', discovered, ['unity-cli', 'unity-biome-cli']);
        assertEq('BR-3d', 'the two MCP bridges, which cannot be probed, make no section when both command lines are selected', manifestOf().includes('## Not selected'), false);

        await installEngineBridges(project, 'unity', discovered, ['unity-cli']);
        assertEq('BR-3d', 'with only the Unity CLI selected, the Biome command line is offered with its probe and the MCP bridges are not',
            [manifestOf().includes('| unity-biome-cli | '), manifestOf().includes('| unity-biome-mcp | Unity Biome MCP'), manifestOf().includes('`ubiome version`')], [true, false, true]);
    } finally {
        fs.rmSync(project, { recursive: true, force: true });
    }
    assertEq('BR-3d', 'an unselected bridge list without probes renders no section',
        renderBridgesManifest({ engineId: 'unity', bridges: [], unselected: [{ fileId: 'unity-biome-mcp', entry: discovered.get('unity-biome-mcp') }] }).includes('## Not selected'), false);
});

// ── BR-2b, second half: nothing is missing from the list either ──────────────
//
// The first half (above) says no other file mentions the kind. This half says every file that the
// readiness criterion names really does, so the list cannot rot into a superset nobody checks.

await group('BR-2b', async () => {
    const mentioning = new Set(sourceFiles('src').filter((file) => fs.readFileSync(path.join(ROOT, file), 'utf8').includes("'cli'")));
    const violations = CLI_KIND_POINTS.filter((file) => !mentioning.has(file)).map((file) => `${file} is listed as an adapter point but no longer names the kind`);
    report('BR-2b', 'every listed adapter point still names the cli kind', CLI_KIND_POINTS.length, violations);
});

// ── BR-2b, third half: the installer and the commands do not branch on the kind of a bridge ──
//
// The adapter exists so that nothing around it has to ask. A comparison with a kind, or a read of the
// `cli` block, in the installer or in a command is the abstraction leaking. Exceptions are listed here
// by file, with the reason; there are none.

const KIND_BRANCH_EXCEPTIONS = new Map([]);
const KIND_BRANCH_PATTERNS = [/\bkind\s*[!=]==?\s*['"](?:mcp|cli)['"]/, /\.cli\b/];

await group('BR-2b', async () => {
    const violations = [];
    const files = [...sourceFiles('src/core/installer'), ...sourceFiles('src/cli/commands')];
    for (const file of files) {
        if (KIND_BRANCH_EXCEPTIONS.has(file)) continue;
        fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, index) => {
            for (const pattern of KIND_BRANCH_PATTERNS) {
                if (pattern.test(line)) violations.push(`${file}:${index + 1}: branches on the kind of a bridge outside the adapter points: ${line.trim()}`);
            }
        });
    }
    report('BR-2b', 'the installer and the commands never branch on the kind of a bridge', files.length, violations);
});

// ── BR-2e: no text a skill, a subagent, a data file or a rules tree carries calls a command-line bridge by its binary ──
//
// The routes of a command-line bridge live on its card and in BRIDGES.md, written at install time.
// A skill that spells the binary has a route table in disguise: it goes stale with the next beta and
// names a tool the project may not have chosen. The binary may appear in a text only as part of
// another word, a path or a hyphenated name.

await group('BR-2e', async () => {
    const violations = [];
    const bridgesRoot = path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME);
    const binaries = new Set();
    for (const file of filesBelow(bridgesRoot).filter((rel) => rel.endsWith('.json') && !rel.includes('/rules/'))) {
        const card = JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
        if (card.kind === 'cli' && typeof card.cli?.binary === 'string') binaries.add(card.cli.binary);
    }

    const roots = ['skills', 'subagents', 'data'];
    const texts = [
        ...roots.flatMap((root) => filesBelow(path.join(ROOT, root))),
        ...rulesTreeFiles(),
    ].filter((file) => file.endsWith('.md'));
    for (const binary of binaries) {
        const escaped = binary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const bare = new RegExp(`(^|[^A-Za-z0-9_./#-])${escaped}([^A-Za-z0-9_./-]|$)`);
        for (const file of texts) {
            fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').forEach((line, index) => {
                if (bare.test(line)) violations.push(`${file}:${index + 1}: names the binary "${binary}" of a command-line bridge: ${line.trim().slice(0, 100)}`);
            });
        }
    }
    if (binaries.size < 1) violations.push('no bridge of kind cli found in the catalog: the guard has no object');
    report('BR-2e', 'no skill, subagent, data file or rules tree names the binary of a command-line bridge', texts.length, violations);
});

// ── UREF: the user references skill ──

const REFERENCES_SKILL = 'skills/unikit-references';
const BRIDGE_ROUTE_SKILL = 'skills/unikit-bridge-route';
const SKILL_BYTE_CEILINGS = { [REFERENCES_SKILL]: 9000, [BRIDGE_ROUTE_SKILL]: 9000 };
const BOOTSTRAP_ANCHOR = '<!-- unikit:extension-point:bootstrap -->';
const MAX_DESCRIPTION_BYTES = 1024;

const readRepo = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The frontmatter of a SKILL.md: its name, the folded description and the list of allowed tools.
function skillFrontmatter(rel) {
    const text = readRepo(rel);
    const end = text.indexOf('\n---', 4);
    const head = text.slice(4, end);
    const description = /^description: >-\n((?:  .*\n?)+)/m.exec(head)?.[1].replace(/\n  /g, ' ').trim() ?? '';
    const tools = /^allowed-tools:\n((?:  - .*\n?)+)/m.exec(head)?.[1].split('\n').filter(Boolean).map((line) => line.slice(4)) ?? [];
    return { name: /^name: (.*)$/m.exec(head)?.[1], description, tools, text };
}

const skillFiles = (skillDir) => filesBelow(path.join(ROOT, skillDir)).filter((file) => file.endsWith('.md'));

await group('UREF-1', async () => {
    const violations = [];
    let scanned = 0;
    const { name, description, tools, text } = skillFrontmatter(`${REFERENCES_SKILL}/SKILL.md`);
    scanned++; if (name !== 'unikit-references') violations.push(`name is "${name}"`);
    scanned++; if (Buffer.byteLength(description) > MAX_DESCRIPTION_BYTES || !/^[\x00-\x7f]+$/.test(description)) violations.push('description too long or not ASCII');
    scanned++; if (!tools.includes('AskUserQuestion') || !tools.includes('Bash(curl *)')) violations.push('allowed-tools lack the question tool or curl');
    const pointers = text.split('\n').filter((line) => line.startsWith('**User questions.**'));
    scanned++; if (pointers.length !== 1 || text.indexOf(pointers[0]) > text.indexOf('\n## ')) violations.push('the user-questions pointer must be one line above the first "## " heading');
    scanned++; if (Buffer.byteLength(text) > SKILL_BYTE_CEILINGS[REFERENCES_SKILL]) violations.push(`SKILL.md is ${Buffer.byteLength(text)} bytes, above ${SKILL_BYTE_CEILINGS[REFERENCES_SKILL]}`);
    report('UREF-1', 'the references skill has the frontmatter, the question pointer and the size the plan gives it', scanned, violations);
});

await group('UREF-2', async () => {
    const violations = [];
    let scanned = 0;
    const skill = readRepo(`${REFERENCES_SKILL}/SKILL.md`);
    const format = readRepo(`${REFERENCES_SKILL}/references/index-format.md`);
    // The description is folded over several lines in the file; the phrase is checked on the unfolded text.
    scanned++; if (!skillFrontmatter(`${REFERENCES_SKILL}/SKILL.md`).description.includes('Nothing is summarised or rewritten')) violations.push('description: "Nothing is summarised or rewritten" is missing');
    for (const phrase of ['never touches `.unikit/references/bridges/`', 'never through a tool that returns a summary', 'Only on the second answer remove']) {
        scanned++; if (!skill.includes(phrase)) violations.push(`SKILL.md: "${phrase}" is missing`);
    }
    scanned++; if (!format.includes('| name | what it is for | kind | origin | updated |')) violations.push('index-format.md: the table header is missing');
    scanned++; if (!skill.includes('{{skills_dir}}/{{self_name}}/references/index-format.md')) violations.push('SKILL.md: index-format.md is not named by its full path');
    report('UREF-2', 'the wording of the references skill is in place', scanned, violations);
});

await group('UREF-4', async () => {
    const skill = readRepo(`${REFERENCES_SKILL}/SKILL.md`);
    const others = skillFiles(REFERENCES_SKILL).filter((file) => !file.endsWith('/SKILL.md')).filter((file) => readRepo(file).includes('unikit:extension-point'));
    assertEq('UREF-4', 'the bootstrap anchor stands once in SKILL.md and nowhere in references/', [skill.split(BOOTSTRAP_ANCHOR).length - 1, others], [1, []]);
});

// ── BRT: the routing skill and the file it keeps ──

const ROUTE_FORMAT = `${BRIDGE_ROUTE_SKILL}/references/format.md`;
const ROUTING_FILE_PATH = '.unikit/bridge-routing.md';
// Every skill reads its settings with `unikit-ai config get` (the **Config reads.** pointer, CFR-2): the one shell it may run.
const CONFIG_GET_BASH_GRANT = 'Bash(unikit-ai config get *)';
const CONFIG_GET_POWERSHELL_GRANT = 'PowerShell(unikit-ai config get *)';

await group('BRT-1', async () => {
    const violations = [];
    let scanned = 0;
    const { name, description, tools, text } = skillFrontmatter(`${BRIDGE_ROUTE_SKILL}/SKILL.md`);
    scanned++; if (name !== 'unikit-bridge-route') violations.push(`name is "${name}"`);
    scanned++; if (Buffer.byteLength(description) > MAX_DESCRIPTION_BYTES || !/^[\x00-\x7f]+$/.test(description)) violations.push('description too long or not ASCII');
    scanned++; if ([...tools].sort().join('|') !== ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'AskUserQuestion', CONFIG_GET_BASH_GRANT, CONFIG_GET_POWERSHELL_GRANT].sort().join('|')) violations.push(`allowed-tools differ (no shell beyond the config read, no subagent, no skill): ${tools.join(', ')}`);
    const pointers = text.split('\n').filter((line) => line.startsWith('**User questions.**'));
    scanned++; if (pointers.length !== 1 || text.indexOf(pointers[0]) > text.indexOf('\n## ')) violations.push('the user-questions pointer must be one line above the first "## " heading');
    scanned++; if (Buffer.byteLength(text) > SKILL_BYTE_CEILINGS[BRIDGE_ROUTE_SKILL]) violations.push(`SKILL.md is ${Buffer.byteLength(text)} bytes, above ${SKILL_BYTE_CEILINGS[BRIDGE_ROUTE_SKILL]}`);
    const others = skillFiles(BRIDGE_ROUTE_SKILL).filter((file) => !file.endsWith('/SKILL.md')).filter((file) => readRepo(file).includes('unikit:extension-point'));
    scanned++; if (text.split(BOOTSTRAP_ANCHOR).length - 1 !== 1 || others.length > 0) violations.push('the bootstrap anchor must stand once in SKILL.md and nowhere in references/');
    const onDisk = fs.readdirSync(path.join(ROOT, BRIDGE_ROUTE_SKILL, 'references')).sort();
    scanned++; if (onDisk.join('|') !== 'format.md') violations.push(`references/ holds ${onDisk.join(', ')}, expected format.md`);
    scanned++; if (!text.includes('{{skills_dir}}/{{self_name}}/references/format.md')) violations.push('SKILL.md: format.md is not named by its full path');
    report('BRT-1', 'the routing skill has the frontmatter, the tools, the question pointer, the anchor and the size the plan gives it', scanned, violations);
});

await group('BRT-2', async () => {
    const violations = [];
    let scanned = 0;
    const skill = readRepo(`${BRIDGE_ROUTE_SKILL}/SKILL.md`);
    const body = skill.slice(skill.indexOf('\n---', 4));
    for (const phrase of ['This skill makes zero calls to any bridge.', 'writes only `.unikit/bridge-routing.md`', 'it does not interpret them', 'never `Write`', 'no file means no routing rules']) {
        scanned++; if (!skill.includes(phrase)) violations.push(`SKILL.md: "${phrase}" is missing`);
    }
    for (const call of ['Bash(', 'Agent(', 'Skill(']) {
        scanned++; if (body.includes(call)) violations.push(`SKILL.md: the body holds the call form ${call}`);
    }
    const format = readRepo(ROUTE_FORMAT);
    for (const phrase of ['| area | when | rule | bridges | why |', '`only`, `first` or `never`', 'Optional: no file means no routing rules']) {
        scanned++; if (!format.includes(phrase)) violations.push(`format.md: "${phrase}" is missing`);
    }
    report('BRT-2', 'the wording the readers and the guards rely on is in the skill and its format', scanned, violations);
});

await group('BRT-3', async () => {
    const violations = [];
    let scanned = 0;
    const kindLine = /^kind ∈ ([^\n(]+?)\s*\(default/m.exec(readRepo('skills/unikit-plan/references/TASK-FORMAT.md'))?.[1];
    const kinds = (kindLine ?? '').split('|').map((word) => word.trim()).filter(Boolean);
    const gateLine = /uses the same seven names: `([^`]+)`/.exec(readRepo('skills/unikit-verify/references/bridge-gates.md'))?.[1];
    const gates = (gateLine ?? '').split('·').map((word) => word.trim()).filter(Boolean);
    scanned++; if (kinds.length !== 6) violations.push(`the editor kinds were read as ${kinds.length} words (${kinds.join(', ')}), expected 6`);
    scanned++; if (gates.length !== 7) violations.push(`the gate names were read as ${gates.length} words (${gates.join(', ')}), expected 7`);
    const skill = readRepo(`${BRIDGE_ROUTE_SKILL}/SKILL.md`);
    const format = readRepo(ROUTE_FORMAT);
    for (const [label, text] of [['SKILL.md', skill], ['format.md', format]]) {
        scanned++; if (kinds.length > 0 && text.includes(kinds.join(' | '))) violations.push(`${label}: copies the list of editor kinds`);
        scanned++; if (gates.length > 0 && text.includes(gates.join(' · '))) violations.push(`${label}: copies the list of gate names`);
        scanned++; if (kinds.length > 0 && kinds.filter((word) => new RegExp(`\\b${word}\\b`).test(text)).length >= 4) violations.push(`${label}: names four or more editor kinds`);
    }
    for (const source of ['{{skills_dir}}/unikit-plan/references/TASK-FORMAT.md', '{{skills_dir}}/unikit-verify/references/bridge-gates.md']) {
        scanned++; if (!skill.includes(source)) violations.push(`SKILL.md does not name its source of area words: ${source}`);
    }
    report('BRT-3', 'the words of the area column are read from the planner and the verifier, never copied into the skill', scanned, violations);
});

await group('BRT-4', async () => {
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const { BRIDGE_ROUTING_FILE } = await dist('core/constants-bridges.js');
    const manifest = renderBridgesManifest({ engineId: 'unity', bridges: [], unselected: [] });
    const skill = readRepo(`${BRIDGE_ROUTE_SKILL}/SKILL.md`);
    const format = readRepo(ROUTE_FORMAT);
    assertEq('BRT-4', 'BRIDGES.md points at the routing file, the skill and its format name the same path, and the constant is the file name',
        [manifest.includes(`\nrouting: ${ROUTING_FILE_PATH} - `), skill.includes(ROUTING_FILE_PATH), format.includes(ROUTING_FILE_PATH), BRIDGE_ROUTING_FILE], [true, true, true, 'bridge-routing.md']);
});

await group('BRT-5', async () => {
    const violations = [];
    let scanned = 0;
    const d3 = /\*\*The order of the bridges\.\*\*[^\n]*/.exec(readRepo('data/dev-principles.md'))?.[0] ?? '';
    const format = readRepo(ROUTE_FORMAT);
    scanned++; if (d3 === '') violations.push('dev-principles.md: the paragraph "The order of the bridges" is missing');
    for (const phrase of [ROUTING_FILE_PATH, '`only`', '`first`', '`never`', 'a row with a `when` beats an area-wide row']) {
        scanned++; if (!d3.includes(phrase)) violations.push(`D3: "${phrase}" is missing`);
    }
    scanned++; if (!format.includes('`only`, `first` or `never`')) violations.push('format.md does not define the three rule words');
    const header = /^\| (area \| when \| rule \| bridges \| why) \|$/m.exec(format)?.[1].split(' | ') ?? [];
    scanned++; if (header.length !== 5) violations.push(`format.md: the table header was read as ${header.length} columns, expected 5`);
    for (const column of ['area', 'when']) {
        scanned++; if (!header.includes(column) || !d3.includes(`\`${column}\``)) violations.push(`the column "${column}" is not named by both the format and D3`);
    }
    report('BRT-5', 'D3 and the routing format say the same about the columns and the three rules', scanned, violations);
});

// ── C7: Context7 reaches the executors that read documentation ───────────────

await group('C7-1', async () => {
    const violations = [];
    let scanned = 0;
    const context7 = JSON.parse(readRepo('mcp/universal/context7.json'));
    const grant = ['resolve-library-id', 'query-docs'];
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };
    check(same(context7['allowed-tools'].skills['unikit-verify'], grant), 'unikit-verify gets the two Context7 tools');
    check(same(context7['allowed-tools'].skills['unikit-execute'], grant), 'unikit-execute gets the two Context7 tools');
    check(same(context7['allowed-tools'].agents['unikit-implement-coordinator'], grant), 'the coordinator gets the two Context7 tools');
    check(same(context7['allowed-tools'].agents['unikit-implement-worker'], grant), 'the worker gets the two Context7 tools');
    check(context7['allowed-tools'].agents['unikit-review-sidecar'] === undefined, 'the review sidecar, a reader without network, gets none');
    for (const rel of ['skills/unikit-verify/SKILL.md', 'skills/unikit-execute/SKILL.md', 'subagents/unikit-implement-worker.md', 'subagents/unikit-implement-coordinator.md']) {
        check(fs.existsSync(path.join(ROOT, rel)), `${rel} must exist to accept the grant`);
    }
    report('C7-1', 'Context7 is granted to verify, execute, the worker and the coordinator', scanned, violations);
});

// ── PWM: Playwright reaches the executors only and starts through npx ────────
//
// A wildcard, like an engine bridge: the vendor ships @latest and renames tools between releases, so a list of
// names would rot. The recipients are the four executing skills and the two implement subagents; the planner, the
// trap, the review sidecar and the game-design skills get nothing. On win32 the same command runs behind `cmd /c`
// (configByPlatform.win32); every other OS falls back to `config`.

const MIN_PLAYWRIGHT_CHECKS = 20;
const PLAYWRIGHT_PACKAGE = '@playwright/mcp@latest';
const PLAYWRIGHT_ISOLATED_FLAG = '--isolated';

await group('PWM-1', async () => {
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const card = JSON.parse(readRepo('mcp/universal/playwright.json'));
    const grants = card['allowed-tools'] ?? {};
    const skills = grants.skills ?? {};
    const agents = grants.agents ?? {};
    const wantSkills = ['unikit-execute', 'unikit-fix', 'unikit-implement', 'unikit-verify'];
    const wantAgents = ['unikit-implement-coordinator', 'unikit-implement-worker'];

    check(same(Object.keys(skills).sort(), wantSkills), `skill recipients are exactly ${wantSkills.join(', ')}, got ${Object.keys(skills).sort().join(', ')}`);
    check(same(Object.keys(agents).sort(), wantAgents), `agent recipients are exactly ${wantAgents.join(', ')}, got ${Object.keys(agents).sort().join(', ')}`);
    for (const [name, grant] of [...Object.entries(skills), ...Object.entries(agents)]) {
        check(same(grant, ['*']), `${name} gets the wildcard and nothing else, got ${JSON.stringify(grant)}`);
    }
    for (const name of ['unikit-plan', 'unikit-bridge-trap']) check(skills[name] === undefined, `${name} gets no Playwright grant`);
    check(agents['unikit-review-sidecar'] === undefined, 'the review sidecar gets no Playwright grant');
    check(!Object.keys(skills).some(name => name.startsWith('unikit-gd-')), 'no game-design skill gets a Playwright grant');
    for (const name of wantSkills) check(fs.existsSync(path.join(ROOT, 'skills', name, 'SKILL.md')), `skills/${name}/SKILL.md must exist to accept the grant`);
    for (const name of wantAgents) check(fs.existsSync(path.join(ROOT, 'subagents', `${name}.md`)), `subagents/${name}.md must exist to accept the grant`);

    const { discoverMcpServers } = await dist('core/mcp.js');
    const { resolvePlatformConfig } = await dist('core/mcp-platform.js');
    const entry = (await discoverMcpServers('unity')).get('playwright');
    check(entry !== undefined, 'the catalog of unity discovers playwright');
    if (entry !== undefined) {
        check(entry.isEngine !== true, 'playwright is a universal server, not a bridge');
        const win = resolvePlatformConfig(entry, 'win32');
        check(win?.command === 'cmd' && same(win?.args?.slice(0, 2), ['/c', 'npx']), `win32 starts through cmd /c npx, got ${JSON.stringify(win)}`);
        for (const platform of ['darwin', 'linux']) {
            const config = resolvePlatformConfig(entry, platform);
            check(config?.command === 'npx', `${platform} starts npx directly, got ${JSON.stringify(config)}`);
            check(Array.isArray(config?.args) && config.args.includes(PLAYWRIGHT_PACKAGE) && config.args.includes(PLAYWRIGHT_ISOLATED_FLAG),
                `${platform} runs ${PLAYWRIGHT_PACKAGE} ${PLAYWRIGHT_ISOLATED_FLAG}, got ${JSON.stringify(config?.args)}`);
            check(same(win?.args?.slice(2), config?.args), `win32 and ${platform} pass the same arguments to npx`);
        }
    }
    check(scanned >= MIN_PLAYWRIGHT_CHECKS, `only ${scanned} checks ran, expected at least ${MIN_PLAYWRIGHT_CHECKS}`);

    report('PWM-1', 'Playwright is granted to the executors only and launches through npx (cmd /c on win32)', scanned, violations);
});

// ── RG: counters that used to be literals now follow the tree ────────────────

await group('RG-1', async () => {
    const violations = [];
    let scanned = 0;
    const skills = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', entry.name, 'SKILL.md')));
    const total = skills.length;
    const designSkills = skills.filter((entry) => entry.name.startsWith('unikit-gd-')).length;
    const readme = readRepo('README.md');
    const started = readRepo('docs/getting-started.md');
    const found = (text, pattern, label) => {
        scanned++;
        const match = pattern.exec(text);
        if (!match) { violations.push(`${label}: no match for ${pattern}`); return null; }
        return match;
    };
    const badge = found(readme, /skills-(\d+)/, 'README badge');
    const all = found(readme, /All (\d+) skills - (\d+) code-pipeline \+ (\d+) game-design/, 'README table');
    const intro = found(started, /(\d+) skills \((\d+) code-pipeline \+ (\d+) game-design\)/, 'getting-started');
    if (badge && Number(badge[1]) !== total) violations.push(`README badge says ${badge[1]}, the tree has ${total}`);
    for (const [label, match] of [['README table', all], ['getting-started', intro]]) {
        if (!match) continue;
        if (Number(match[1]) !== total) violations.push(`${label} says ${match[1]} skills, the tree has ${total}`);
        if (Number(match[2]) + Number(match[3]) !== total) violations.push(`${label}: ${match[2]} + ${match[3]} is not ${total}`);
        if (Number(match[3]) !== designSkills) violations.push(`${label} says ${match[3]} game-design skills, the tree has ${designSkills}`);
    }
    const tree = found(started, /# (\d+) skills \(or fewer/, 'getting-started tree');
    if (tree && Number(tree[1]) !== total) violations.push(`the getting-started tree comment says ${tree[1]}, the tree has ${total}`);
    report('RG-1', 'the skill counters of README and getting-started follow the skills directory', scanned, violations);
});

await group('RG-2', async () => {
    const registry = JSON.parse(readRepo('data/extension-points.json'));
    const withoutAnchor = ['unikit-help', 'unikit-skills-context'];
    const total = fs.readdirSync(path.join(ROOT, 'skills'), { withFileTypes: true }).filter((entry) => entry.isDirectory() && fs.existsSync(path.join(ROOT, 'skills', entry.name, 'SKILL.md'))).length;
    assertEq('RG-2', 'every skill has an extension anchor except the two that deliberately have none',
        [Object.keys(registry.skills).length + withoutAnchor.length, withoutAnchor.some((name) => registry.skills[name] !== undefined)], [total, false]);
});

// ── BR-10e: the value of the `Editor tasks` setting is spelled the 3.0.0 way by everyone who writes or reads it ──
//
// The planner writes `engine-bridge`; the executors and verify read it (and read the 2.x `mcp` as the same
// value, by saying so once). A reader that lists `mcp` as THE value would send a 3.0.0 plan down the
// "unknown setting" path, and nothing else in the suite would notice.

await group('BR-10e', async () => {
    const owners = [
        'skills/unikit-implement/SKILL.md', 'skills/unikit-verify/SKILL.md', 'skills/unikit-plan/SKILL.md',
        'skills/unikit-plan/references/mode-fast.md', 'skills/unikit-plan/references/mode-full.md',
        'skills/unikit-plan/references/ultra-stateful.md', 'skills/unikit-plan/references/TASK-FORMAT.md',
    ];
    const violations = [];
    for (const rel of owners) {
        const text = readRepo(rel);
        if (!/Editor tasks:\s*`?<?engine-bridge/.test(text)) violations.push(`${rel}: does not spell the value engine-bridge`);
        if (/Editor tasks:\s*`?<?mcp\b/.test(text)) violations.push(`${rel}: still lists mcp as the value of Editor tasks`);
    }
    report('BR-10e', 'every text that writes or reads the Editor tasks setting spells the 3.0.0 value', owners.length, violations);
});

// ── BR-14: the version of an MCP bridge is read from the settings files of the project ──

await group('BR-14', async () => {
    const { parseMcpServerEntry } = await dist('core/mcp-schema.js');
    const { mcpSettingsFiles } = await dist('core/agents.js');
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const before = passed;
    const base = { key: 'm', code: 'm-code', fullName: 'M', shortName: 'M', is_engine: true, config: { command: 'x' } };
    const parsed = (patch, extra = base) => captureWarnings(() => parseMcpServerEntry({ ...extra, ...patch }, '.', 'm.json'));

    const good = parsed({ versionProbe: { in: 'args', pattern: '@v(\\d+)' } });
    assertEq('BR-14', 'a version probe with one capture group is kept, with no warning',
        [good.result?.versionProbe, good.lines.length], [{ in: 'args', pattern: '@v(\\d+)' }, 0]);
    for (const [label, versionProbe] of [
        ['a pattern with no group', { in: 'args', pattern: '@v\\d+' }],
        ['a pattern with two groups', { in: 'args', pattern: '(a)(b)' }],
        ['a pattern that does not compile', { in: 'args', pattern: '(' }],
        ['a field that is not args', { in: 'env', pattern: '(a)' }],
        ['a value that is not an object', 'args'],
    ]) {
        const bad = parsed({ versionProbe });
        assertEq('BR-14', `${label} is dropped with one warning, the entry survives`,
            [bad.result?.versionProbe, bad.lines.length, bad.result === null], [undefined, 1, false]);
    }
    const cliEntry = { key: 'c', code: 'c', fullName: 'C', shortName: 'C', is_engine: true, kind: 'cli', cli: { binary: 'tool', projectFlag: '--project-path', forms: { call: 'tool command --project-path "<p>"' } } };
    const onCli = parsed({ versionProbe: { in: 'args', pattern: '(a)' } }, cliEntry);
    assertEq('BR-14', 'a version probe on a command-line bridge is ignored with a warning', [onCli.result?.versionProbe, onCli.lines.length], [undefined, 1]);

    assertEq('BR-14', 'the settings files are those of the agents with MCP, each once, in the order of the agents; an unknown id is skipped',
        mcpSettingsFiles(['claude', 'universal', 'cursor', 'codex', 'nope']), ['.mcp.json', '.cursor/mcp.json', '.codex/config.toml']);
    assertEq('BR-14', 'no agent, no settings file', mcpSettingsFiles([]), []);

    const entry = parsed({ versionProbe: { in: 'args', pattern: '@v(\\d[^#\\s]*)' } }).result;
    const rendered = (settingsFiles) => renderBridgesManifest({
        engineId: 'unity', bridges: [{ fileId: 'm', entry: { ...entry, originDir: 'unity' }, hasRulesTree: false }], unselected: [], settingsFiles,
    });
    const versionRow = (text) => text.split('\n').find(line => line.startsWith('| probe version | ')) ?? '';
    const row = versionRow(rendered(['.mcp.json', '.cursor/mcp.json']));
    assertEq('BR-14', 'an MCP block with a version probe reads the version from the settings files of the project',
        [row.includes('the entry `m-code`'), row.includes('(`.mcp.json`, `.cursor/mcp.json`)'), row.includes('@v(\\d[^#\\s]*)'), row.includes('{{ VERSION }}')], [true, true, true, true]);
    assertEq('BR-14', 'without settings files the row says none', versionRow(rendered([])).includes('(none)'), true);
    assertEq('BR-14', 'an MCP block without a version probe has no such row',
        versionRow(renderBridgesManifest({ engineId: 'unity', bridges: [{ fileId: 'm', entry: { ...parsed({}).result, originDir: 'unity' }, hasRulesTree: false }], unselected: [], settingsFiles: ['.mcp.json'] })), '');

    const biomeCard = JSON.parse(readRepo('engine-bridges/unity/unity-biome-mcp.json'));
    const probePattern = new RegExp(biomeCard.versionProbe.pattern);
    assertEq('BR-14', 'the Biome pattern finds the pinned version and skips the placeholder',
        [probePattern.exec('git+https://github.com/german-krasnikov/unity-biome-mcp.git@v2.1.0#subdirectory=server')?.[1], probePattern.exec('git+https://x.git@v{{ VERSION }}#subdirectory=server')], ['2.1.0', null]);
    const token = '{' + 'version' + '}';
    assertEq('BR-14', 'no card names the version of a bridge as a token of a documentation pointer any more',
        filesBelow(path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME)).filter((rel) => rel.endsWith('.json') && !rel.includes('/rules/')).filter((rel) => readRepo(rel).includes(token)), []);

    report('BR-14', 'version probe checks ran', passed - before, []);
});

// ── BR-15: the stamp of a delivered rules file ───────────────────────────────

await group('BR-15', async () => {
    const { stampDeliveredMarkdown } = await dist('core/bridges/stamp.js');
    const before = passed;
    const table = '| field | value |\n|---|---|\n| bridge | b |\n';
    const comments = (text) => (text.match(/^<!-- .* -->$/gm) ?? []).length;

    const withTitle = stampDeliveredMarkdown('b', '# Title\n\nbody line\n');
    assertEq('BR-15', 'the stamp table sits right under the first heading, the title stays first',
        [withTitle.startsWith(`# Title\n\n${table}\n<!--`), withTitle.endsWith('\nbody line\n'), comments(withTitle)], [true, true, 3]);
    assertEq('BR-15', 'the comment says where to fix the file', withTitle.includes('not here'), true);

    const level2 = stampDeliveredMarkdown('b', '## Gate calibration\n\n| gate | reachable |\n|---|---|\n| a | yes |\n');
    assertEq('BR-15', 'a file that starts with a level-2 heading is stamped under it, with one blank line before its own table',
        [level2.startsWith(`## Gate calibration\n\n${table}\n<!--`), level2.includes('-->\n\n| gate | reachable |\n'), /\n\n\n/.test(level2)], [true, true, false]);

    const noHeading = stampDeliveredMarkdown('b', 'only a sentence');
    assertEq('BR-15', 'a file with no heading gets the stamp on top', [noHeading.startsWith(table), noHeading.endsWith('\n\nonly a sentence\n')], [true, true]);

    const fenced = stampDeliveredMarkdown('b', '```bash\n# not a heading\n```\n\n# Real\n\nbody');
    assertEq('BR-15', 'a hash line inside a fenced block is not the heading', fenced.startsWith('```bash\n# not a heading\n```\n\n# Real\n\n| field | value |'), true);

    const headingOnly = stampDeliveredMarkdown('b', '# Title');
    assertEq('BR-15', 'a heading alone: the stamp follows and the text ends in one newline',
        [headingOnly.startsWith(`# Title\n\n${table}`), headingOnly.endsWith('-->\n') && !headingOnly.endsWith('\n\n')], [true, true]);

    assertEq('BR-15', 'surrounding whitespace is trimmed and the result is stable',
        [stampDeliveredMarkdown('b', '\n\n# T\n\nx\n\n\n') === stampDeliveredMarkdown('b', '# T\n\nx'), stampDeliveredMarkdown('b', '# T\n\nx') === stampDeliveredMarkdown('b', '# T\n\nx')], [true, true]);
    assertEq('BR-15', 'the bridge id is the only thing that differs between two bridges',
        stampDeliveredMarkdown('a-b', '# T\n\nx').replace('a-b', 'c-d'), stampDeliveredMarkdown('c-d', '# T\n\nx'));

    report('BR-15', 'stamp checks ran', passed - before, []);
});

// ── SP: the search procedure of the executors (D2, D3, D6, D8) and what they report ──

const DEV_PRINCIPLES = 'data/dev-principles.md';
const sectionOf = (text, from, to) => {
    const start = text.indexOf(from);
    const end = text.indexOf(to, start + from.length);
    return start < 0 ? '' : text.slice(start, end < 0 ? text.length : end);
};

await group('SP-1', async () => {
    const d6 = sectionOf(readRepo(DEV_PRINCIPLES), '### D6. ', '### D7. ');
    const violations = [];
    const phrases = [
        'from the narrow to the wide', 'the `catalog search` row', 'the `catalog tags` row', 'the `catalog tag` row', 'the `catalog groups` row', 'the `catalog group` row',
        'a value that is not in the list answers with an empty result and no error', 'or with an error that says no command by that name is available',
        'The whole catalog is never read.', 'INFO [bridge-search]', 'WARN [bridge-search]', 'Ask the bridge for the schema', 'always, whatever the documentation says', 'take the next bridge by D3',
    ];
    for (const phrase of phrases) if (!d6.includes(phrase)) violations.push(`D6: "${phrase}" is missing`);
    const order = ['the `catalog search` row', 'the `catalog tags` row', 'the `catalog groups` row'].map((phrase) => d6.indexOf(phrase));
    if (!(order[0] >= 0 && order[0] < order[1] && order[1] < order[2])) violations.push('D6: the steps are not in the order word, tags, groups');
    report('SP-1', 'D6 searches the live catalog from the narrow to the wide, takes tag and group values from the listing and asks for the schema always', phrases.length + 1, violations);
});

await group('SP-2', async () => {
    const text = readRepo(DEV_PRINCIPLES);
    const d8 = text.slice(text.indexOf('### D8. '));
    const violations = [];
    const phrases = ['Three sources, in this order', 'the `guide` row of its block', 'A method it names is a candidate, not a fact', 'The ordinary search of the method',
        'its `context7` row', 'Only a reader granted that server reaches for it', 'Reference: trigger <1|2>'];
    for (const phrase of phrases) if (!d8.includes(phrase)) violations.push(`D8: "${phrase}" is missing`);
    const gone = ['`FILES.md`', 'The version check', 'Docs: <bridge>', 'none collected', 'collected documentation', 'collected copy', 'references/bridges', 'INFO [reference]',
        'table of contents', 'CATALOG', 'hint, never a guarantee', '`ready:`', '_' + 'engine'];
    for (const phrase of gone) if (text.includes(phrase)) violations.push(`dev-principles.md still has "${phrase}"`);
    report('SP-2', 'D8 names the rule of the bridge, then the ordinary search, then the library; the collected copy is gone from the file', phrases.length + gone.length, violations);
});

await group('SP-3', async () => {
    const violations = [];
    let scanned = 0;
    const has = (rel, phrase, expected = true) => {
        scanned++;
        if (readRepo(rel).includes(phrase) !== expected) violations.push(`${rel}: "${phrase}" ${expected ? 'is missing' : 'must not be there'}`);
    };
    has('subagents/unikit-implement-worker.md', '- `search:` — the `INFO [bridge-search]` selection lines');
    has('subagents/unikit-implement-coordinator.md', 'Bridge search:');
    has('skills/unikit-implement/SKILL.md', 'D6 step 2');
    has('skills/unikit-fix/SKILL.md', 'D6 step 2');
    for (const rel of ['skills/unikit-implement/SKILL.md', 'skills/unikit-fix/SKILL.md', 'skills/unikit-verify/SKILL.md']) has(rel, 'from the narrow to the wide', false);
    report('SP-3', 'the executors point at D6 for the chosen command, the worker and the coordinator report the selection lines, nobody restates the search order', scanned, violations);
});

await group('SP-4', async () => {
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const { orderBridges } = await dist('core/bridges/selection.js');
    const { discoverMcpServers } = await dist('core/mcp.js');
    const discovered = await discoverMcpServers('unity');
    const manifest = renderBridgesManifest({
        engineId: 'unity',
        bridges: orderBridges(discovered, ['unity-cli', 'unity-biome-mcp']).map(({ fileId, entry }) => ({ fileId, entry, hasRulesTree: true })),
        unselected: [],
        settingsFiles: ['.mcp.json'],
    });
    const printed = new Set([...manifest.matchAll(/^\| ([a-z][a-z0-9 ]*) \| /gm)].map((match) => match[1]));
    const named = [...readRepo(DEV_PRINCIPLES).matchAll(/`([a-z][a-z0-9 ]*)` rows?\b/g)].map((match) => match[1]);
    const violations = [...new Set(named)].filter((label) => !printed.has(label)).map((label) => `dev-principles.md names the row "${label}", BRIDGES.md prints no such row`);
    if (named.length < 8) violations.push(`only ${named.length} row names were found in dev-principles.md, expected at least 8`);
    report('SP-4', 'every row of BRIDGES.md that dev-principles.md names is printed', named.length, violations);
});

// ── SP-5: the order of the bridges binds every step, and a step that leaves it says why ──

await group('SP-5', async () => {
    const violations = [];
    let scanned = 0;
    const check = (ok, message) => { scanned++; if (!ok) violations.push(message); };
    const text = readRepo(DEV_PRINCIPLES);
    const boundary = text.indexOf(LAZY_BOUNDARY_MARKER);
    const workflow = sectionOf(boundary < 0 ? '' : text.slice(0, boundary), '## Engine workflow', '## Code conventions');
    const d3 = sectionOf(text, '### D3. ', '### D4. ');
    check(boundary >= 0 && workflow !== '' && d3 !== '', 'dev-principles.md: the lazy-read boundary, the Engine workflow or D3 was not found');
    check(!text.includes('but the choice stays yours'), 'dev-principles.md: the order of the bridges is a matter of choice again ("the choice stays yours")');
    check(workflow.includes('The order binds every step') && workflow.includes('needs a reason') && workflow.includes('`INFO [bridge-order]`'),
        'Engine workflow (read on every Bootstrap): a bridge that is not the first one is not tied to a printed reason');
    for (const phrase of [
        '**A bridge that is not the first.**', '`INFO [bridge-order] <step>: <bridge> (first: <bridge>; <why>)`', 'once per step',
        '`routing row <area> <rule>`', '`no route`', '`unavailable: <the observation>`', 'is none of these',
    ]) check(d3.includes(phrase), `D3: "${phrase}" is missing`);
    const format = readRepo(ROUTE_FORMAT);
    const { renderBridgesManifest } = await dist('core/bridges/manifest.js');
    const routingLine = /\nrouting: [^\n]*/.exec(renderBridgesManifest({ engineId: 'unity', bridges: [], unselected: [] }))?.[0] ?? '';
    for (const [label, body] of [['format.md', format], ['the routing line of BRIDGES.md', routingLine]]) {
        check(body.includes('only the steps of its own area') && body.includes('every other step'), `${label}: does not say that a row decides only the steps of its own area`);
    }
    check(format.includes('<!-- Read by the agents when they choose a bridge.') && format.includes('only the steps of its own area'), 'format.md: the header comment written into the file does not carry the scope of a row');
    check(readRepo('subagents/unikit-implement-worker.md').includes('`INFO [bridge-order]`'), 'the worker does not return its INFO [bridge-order] lines');
    report('SP-5', 'a row decides only its own area, every other step follows the order, and a bridge that is not the first is announced with its reason', scanned, violations);
});

// ── NB: nothing of the retired documentation skill is left ──

await group('NB-1', async () => {
    // The names are built from parts so that this file does not name what it forbids.
    const skill = 'unikit-bridge-' + 'docs';
    const folder = 'references/' + 'bridges';
    const allowFolder = new Set(['skills/unikit-references/SKILL.md', 'docs/skills.md', 'scripts/test-bridges.mjs']);
    const roots = ['skills', 'subagents', 'data', 'src', PACKAGE_BRIDGES_DIR_NAME, 'scripts', 'docs'];
    const files = [...roots.flatMap((root) => filesBelow(path.join(ROOT, root))), 'README.md', 'AGENTS.md']
        .filter((file) => /\.(md|ts|json|yaml|mjs|sh)$/.test(file) && !file.includes('/test-fixtures/') && !file.includes('/node_modules/'));
    const violations = [];
    for (const file of files) {
        const text = readRepo(file);
        if (text.includes(skill) && file !== 'scripts/test-bridges.mjs') violations.push(`${file}: names the retired skill`);
        if (text.includes(folder) && !allowFolder.has(file)) violations.push(`${file}: names the retired folder`);
    }
    for (const file of filesBelow(path.join(ROOT, PACKAGE_BRIDGES_DIR_NAME)).filter((rel) => rel.endsWith('.json') && !rel.includes('/rules/'))) {
        if (JSON.parse(readRepo(file)).docs?.sources !== undefined) violations.push(`${file}: still carries docs.sources`);
    }
    assertEq('NB-1', 'the skill directory is gone', fs.existsSync(path.join(ROOT, 'skills', skill)), false);
    report('NB-1', 'no text, card or code names the retired documentation skill or its folder', files.length, violations);
});

// (groups of later tasks are appended above this line, each under its own banner)

console.log(`\nEngine bridge guards: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
