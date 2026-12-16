// Unit tests for the engine-block filter (`applyEngineFilter`, `findEngineBlockIds`), EB-u1…EB-u14.
// Consumed from scripts/test-skills.sh Part 7f4. Imports the compiled build: the parent harness
// builds before running it.

import path from 'path';
import os from 'os';
import fs from 'fs/promises';
import { fileURLToPath, pathToFileURL } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST = path.resolve(__dirname, '..', 'dist');
const load = rel => import(pathToFileURL(path.join(DIST, rel)).href);

const { applyEngineFilter, findEngineBlockIds } = await load('core/engine-filter.js');
const { applyAgentFilter } = await load('core/agent-filter.js');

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

function assertThrows(name, fn, fragment) {
    try {
        fn();
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes(fragment)) pass(name);
        else fail(name, `error ${JSON.stringify(msg)} lacks ${JSON.stringify(fragment)}`);
        return;
    }
    fail(name, `expected an error with ${JSON.stringify(fragment)}`);
}

const U = '<!-- unikit:engines unity -->';
const NOT_U = '<!-- unikit:engines !unity -->';
const END = '<!-- unikit:engines-end -->';

// EB-u1 inclusion
{
    const src = ['before', U, 'unity line', END, 'after'].join('\n');
    assertEq('EB-u1 unity kept on unity', applyEngineFilter(src, 'unity').content, 'before\nunity line\nafter');
    assertEq('EB-u1 unity dropped on godot', applyEngineFilter(src, 'godot').content, 'before\nafter');
}

// EB-u2 exclusion
{
    const src = ['a', NOT_U, 'not unity', END, 'b'].join('\n');
    assertEq('EB-u2 !unity dropped on unity', applyEngineFilter(src, 'unity').content, 'a\nb');
    assertEq('EB-u2 !unity kept on godot-net', applyEngineFilter(src, 'godot-net').content, 'a\nnot unity\nb');
}

// EB-u3 exact id, no inheritance
{
    const src = ['a', '<!-- unikit:engines godot -->', 'godot line', END, 'b'].join('\n');
    assertEq('EB-u3 godot block dropped on godot-net', applyEngineFilter(src, 'godot-net').content, 'a\nb');
}

// EB-u4 list
{
    const src = ['<!-- unikit:engines godot, godot-net -->', 'both', END].join('\n');
    assertEq('EB-u4 list kept on godot', applyEngineFilter(src, 'godot').content, 'both');
    assertEq('EB-u4 list kept on godot-net', applyEngineFilter(src, 'godot-net').content, 'both');
    assertEq('EB-u4 list dropped on unity', applyEngineFilter(src, 'unity').content, '');
}

// EB-u5 unknown id
{
    const src = ['x', '<!-- unikit:engines bevy -->', 'bevy line', END, 'y'].join('\n');
    const r = applyEngineFilter(src, 'unity');
    assertEq('EB-u5 bevy block dropped on unity', r.content, 'x\ny');
    assertEq('EB-u5 unknownIds', r.unknownIds, ['bevy']);
    const ex = ['x', '<!-- unikit:engines !bevy -->', 'not bevy', END, 'y'].join('\n');
    const r2 = applyEngineFilter(ex, 'unity');
    assertEq('EB-u5 !bevy kept on unity', r2.content, 'x\nnot bevy\ny');
    assertEq('EB-u5 !bevy unknownIds', r2.unknownIds, ['bevy']);
    const known = applyEngineFilter(['<!-- unikit:engines unity, godot -->', 'z', END].join('\n'), 'unity');
    assertEq('EB-u5 known ids not reported', known.unknownIds, []);
}

// EB-u6 mixed include/exclude
assertThrows('EB-u6 mixed list', () => applyEngineFilter(['<!-- unikit:engines unity,!godot -->', 'x', END].join('\n'), 'unity'), 'mixes');

// EB-u7 nested engine blocks
assertThrows('EB-u7 nested', () => applyEngineFilter([U, '<!-- unikit:engines godot -->', 'x', END, END].join('\n'), 'unity'), 'nested');

// EB-u8 inline marker
assertThrows('EB-u8 inline start', () => applyEngineFilter('пример `<!-- unikit:engines unity -->` в тексте\n', 'unity'), 'inline');
assertThrows('EB-u8 inline end', () => applyEngineFilter(`a ${END} b\n`, 'unity'), 'inline');

// EB-u9 unclosed / end without start
assertThrows('EB-u9 unclosed', () => applyEngineFilter([U, 'x'].join('\n'), 'unity'), 'unclosed');
assertThrows('EB-u9 end without start', () => applyEngineFilter(['x', END].join('\n'), 'unity'), 'without a start');
assertThrows('EB-u9 empty list', () => applyEngineFilter(['<!-- unikit:engines , -->', 'x', END].join('\n'), 'unity'), 'empty engine list');

// EB-u10 nested inside an agent block
{
    const src = [
        '<!-- unikit:agents claude -->',
        'claude only',
        U,
        'claude on unity',
        END,
        NOT_U,
        'claude elsewhere',
        END,
        '<!-- unikit:end -->',
        'common',
    ].join('\n');
    const claudeUnity = applyEngineFilter(applyAgentFilter(src, 'claude'), 'unity').content;
    assertEq('EB-u10 claude+unity', claudeUnity, 'claude only\nclaude on unity\ncommon');
    const codexUnity = applyEngineFilter(applyAgentFilter(src, 'codex'), 'unity').content;
    assertEq('EB-u10 codex drops the outer block', codexUnity, 'common');
}

// EB-u11 frontmatter not parsed; fast path returns the same string
{
    const src = '---\nname: x\ndescription: "<!-- unikit:engines unity -->"\n---\nbody\n';
    const r = applyEngineFilter(src, 'godot');
    assertTrue('EB-u11 fast path returns the same string', r.content === src);
    assertEq('EB-u11 no unknown ids', r.unknownIds, []);
    const withFm = '---\nname: x\ndescription: "<!-- unikit:engines bevy -->"\n---\n' + [U, 'u', END].join('\n');
    assertEq('EB-u11 frontmatter kept as is', applyEngineFilter(withFm, 'unity').content, '---\nname: x\ndescription: "<!-- unikit:engines bevy -->"\n---\nu');
    assertEq('EB-u11 findEngineBlockIds skips frontmatter', findEngineBlockIds(withFm), ['unity']);
}

// EB-u12 undefined engine; triple blank lines collapse
{
    const src = ['top', '', U, 'u', END, '', NOT_U, 'not u', END, '', '', 'bottom'].join('\n');
    assertEq('EB-u12 undefined engine', applyEngineFilter(src, undefined).content, 'top\n\nnot u\n\nbottom');
    assertEq('EB-u12 findEngineBlockIds', findEngineBlockIds(['<!-- unikit:engines !bevy, unity -->', END, '<!-- unikit:engines unity -->'].join('\n')), ['bevy', 'unity']);
}

// EB-u13 / EB-u14 — subagent and extension-injection rendering (task 5).
{
    let shared = null;
    let render = null;
    try { shared = await load('core/installer/shared.js'); } catch { shared = null; }
    try { render = await load('core/extension-render.js'); } catch { render = null; }
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'unikit-eb-'));
    try {
        if (shared && typeof shared.renderSubagent === 'function') {
            const file = path.join(tmp, 'sub.md');
            await fs.writeFile(file, ['---', 'name: sub', 'description: d', '---', 'head', U, 'unity sub', END, NOT_U, 'other sub', END, ''].join('\n'));
            const onUnity = await shared.renderSubagent(file, 'claude', 'sub', 'unity', null);
            const onGodot = await shared.renderSubagent(file, 'claude', 'sub', 'godot', null);
            assertTrue('EB-u13 subagent on unity keeps the unity block', onUnity.includes('unity sub') && !onUnity.includes('other sub') && !onUnity.includes('unikit:engines'), onUnity);
            assertTrue('EB-u13 subagent on godot keeps the !unity block', onGodot.includes('other sub') && !onGodot.includes('unity sub') && !onGodot.includes('unikit:engines'), onGodot);
        } else {
            fail('EB-u13', 'renderSubagent not found in dist/core/installer/shared.js');
        }
        if (render && typeof render.renderExtensionText === 'function') {
            const ctx = {
                agent: { id: 'claude', installedSkills: [], installedSubagents: [] },
                engine: 'godot',
                mcpBridgeCode: null,
                target: 'unikit-plan',
                referenceBaseDir: '.claude/skills/unikit-plan/references/ext/x',
                referenceNames: new Set(),
            };
            const text = ['<!-- unikit:engines godot -->', 'godot text', END, U, 'unity text', END].join('\n');
            for (const mode of ['block', 'reference']) {
                const r = render.renderExtensionText(text, ctx, mode);
                assertTrue(`EB-u14 ${mode}: godot kept, unity dropped`, r.ok && r.text.includes('godot text') && !r.text.includes('unity text') && !r.text.includes('unikit:engines'), JSON.stringify(r));
                const bad = render.renderExtensionText([U, 'x'].join('\n'), ctx, mode);
                assertTrue(`EB-u14 ${mode}: unclosed block is render-failed`, !bad.ok && bad.reason === 'render-failed' && String(bad.detail).includes('engine-filter:'), JSON.stringify(bad));
            }
        } else {
            fail('EB-u14', 'renderExtensionText not found in dist/core/extension-render.js');
        }
    } finally {
        await fs.rm(tmp, { recursive: true, force: true });
    }
}

console.log(`\nengine-filter: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
