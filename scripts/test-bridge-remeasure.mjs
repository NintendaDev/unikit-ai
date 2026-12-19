// Behaviour of scripts/bridge-remeasure/ on trimmed snapshots of 2026-12-19 (BRM-1…BRM-17).
// Consumed from scripts/test-skills.sh (Part 7f16). Exit 14 of the before tree keeps one error code on purpose,
// to exercise the exit-code diff (the real 1.3.0 and 1.4.0 tables are equal). Writes only into a temporary directory.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SCRIPT_DIR = path.join(ROOT, 'scripts', 'bridge-remeasure');
const SCRIPT = path.join(SCRIPT_DIR, 'unity-cli.mjs');
const FIXTURES = path.join(ROOT, 'scripts', 'test-fixtures', 'bridge-remeasure');
const BEFORE = path.join(FIXTURES, 'before');
const AFTER = path.join(FIXTURES, 'after');
const WIDENED = path.join(FIXTURES, 'after-widened');
const RULES_FILE = path.join(FIXTURES, 'rules', 'sample.md');
const RULES_REL = 'scripts/test-fixtures/bridge-remeasure/rules/sample.md';
const FAKE_UNITY = path.join('scripts', 'test-fixtures', 'bridge-remeasure', 'fake-unity.mjs');
const PLANNED = 17;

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

function check(name, problems) {
    if (problems.length === 0) pass(name);
    else fail(name, problems.join('; '));
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const expectEq = (problems, label, got, want) => {
    if (!same(got, want)) problems.push(`${label}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
};
const expectHas = (problems, label, text, part) => {
    if (!String(text).includes(part)) problems.push(`${label}: missing ${JSON.stringify(part)}`);
};
const load = rel => import(pathToFileURL(path.join(SCRIPT_DIR, rel)).href);
const runCli = (args, env) => spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8', shell: false, cwd: ROOT, env: env ?? process.env,
});

let snapshots;
let diff;
let names;
try {
    snapshots = await load('lib/snapshots.mjs');
    diff = await load('lib/diff.mjs');
    names = await load('lib/names.mjs');
} catch (err) {
    fail('BRM-load', err.message);
    console.log(`\nbridge-remeasure: ${passed} passed, ${failed} failed`);
    process.exit(1);
}

let before;
let after;
try {
    before = snapshots.readSnapshot(BEFORE);
    after = snapshots.readSnapshot(AFTER);
} catch (err) {
    fail('BRM-load', err.message);
    console.log(`\nbridge-remeasure: ${passed} passed, ${failed} failed`);
    process.exit(1);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'brm-'));

try {
    // BRM-1 flattenCliTree: both tree forms, option value kinds, global options, exit codes.
    {
        const p = [];
        const sortedPaths = [...before.tree.nodes.keys()].sort((a, b) => a.localeCompare(b, 'en'));
        expectEq(p, 'before nodes', sortedPaths, ['close', 'command', 'pipeline', 'pipeline install', 'status']);
        const cmd = before.tree.nodes.get('command').options;
        expectEq(p, '--detail', cmd.get('--detail')?.takes, 'optional');
        expectEq(p, '--timeout', cmd.get('--timeout')?.takes, 'required');
        expectEq(p, '--tags', cmd.get('--tags')?.takes, 'none');
        const globals = ['--format', '--json', '--no-color', '--non-interactive', '--quiet'];
        expectEq(p, 'before globals', [...before.tree.globalOptions.keys()].sort(), globals);
        expectEq(p, 'after nodes', after.tree.nodes.size, 8);
        expectEq(p, 'after globals', [...after.tree.globalOptions.keys()].sort(), globals);
        expectEq(p, 'before exit codes', [...before.tree.exitCodes.keys()], [12, 14, 17]);
        check('BRM-1 flattenCliTree', p);
    }

    // BRM-2 unwrapEnvelope + flattenCatalog: bare value and envelope, every boolean field.
    {
        const p = [];
        expectEq(p, 'unwrap envelope', snapshots.unwrapEnvelope({ success: true, data: { x: 1 } }), { x: 1 });
        expectEq(p, 'unwrap bare', snapshots.unwrapEnvelope({ commands: [] }), { commands: [] });
        expectEq(p, 'before size', before.catalog.size, 6);
        expectEq(p, 'after size', after.catalog.size, 7);
        expectEq(p, 'test run flags', after.catalog.get('test run')?.flags,
            { mainThreadRequired: true, readOnly: false, destructive: false, idempotent: false, mayReloadDomain: true });
        check('BRM-2 flattenCatalog', p);
    }

    // BRM-3 diffCliTrees.
    {
        const p = [];
        const d = diff.diffCliTrees(before.tree, after.tree);
        expectEq(p, 'addedNodes', d.addedNodes, ['wait', 'wait operation', 'wait ready']);
        expectEq(p, 'removedNodes', d.removedNodes, []);
        expectEq(p, 'changedOptions', d.changedOptions, [
            { path: 'close', added: ['--discard', '--save'], removed: [] },
            { path: 'command', added: ['--wait'], removed: [] },
            { path: 'pipeline install', added: ['--install-global-skill'], removed: [] },
        ]);
        expectEq(p, 'changedExitCodes codes', d.changedExitCodes.map(c => c.code), [14]);
        expectEq(p, 'exit 14 after', d.changedExitCodes[0]?.after?.errorCodes, ['EDITOR_TIMEOUT', 'TEST_TIMED_OUT']);
        check('BRM-3 diffCliTrees', p);
    }

    // BRM-4 diffCatalogs.
    {
        const p = [];
        const d = diff.diffCatalogs(before.catalog, after.catalog);
        expectEq(p, 'addedCommands', d.addedCommands.map(c => c.command), ['asset refresh', 'editor save_project']);
        expectEq(p, 'removedCommands', d.removedCommands, ['diagnostics report_evals']);
        expectEq(p, 'changedParams', d.changedParams, [
            { command: 'scene get_hierarchy', added: ['depth', 'include-components', 'root'], removed: [] },
            { command: 'scene open', added: ['discard', 'save'], removed: [] },
            { command: 'test run', added: ['save'], removed: [] },
            { command: 'test status', added: ['id'], removed: [] },
        ]);
        expectEq(p, 'changedFlags length', d.changedFlags.length, 1);
        const f = d.changedFlags[0] ?? {};
        expectEq(p, 'flag command', f.command, 'test run');
        expectEq(p, 'flag field', f.field, 'mayReloadDomain');
        if (f.before !== undefined) p.push(`flag before: expected undefined, got ${f.before}`);
        expectEq(p, 'flag after', f.after, true);
        check('BRM-4 diffCatalogs', p);
    }

    // BRM-5 detailParamCommands.
    {
        const p = [];
        expectEq(p, 'detail', diff.detailParamCommands(after.catalog), [
            { command: 'component get_fields', readOnly: true },
            { command: 'test status', readOnly: true },
        ]);
        check('BRM-5 detailParamCommands', p);
    }

    // BRM-6 a writing command with a detail parameter fails the read-only check (exit 3).
    {
        const p = [];
        const r = runCli(['diff', '--before', BEFORE, '--after', WIDENED]);
        expectEq(p, 'exit', r.status, 3);
        expectHas(p, 'stdout', r.stdout, 'NOT READ-ONLY: `probe write_detail`');
        expectHas(p, 'stderr', r.stderr, '[WARN][bridge-remeasure] a command with a detail parameter does not only read');
        expectHas(p, 'report', r.stdout, '- not compared: cli-tree.json is missing in');
        check('BRM-6 diff widened detail → exit 3', p);
    }

    // BRM-7 renderReport: header, sections, rows of "What is new", determinism.
    {
        const p = [];
        const input = () => ({
            before,
            after,
            treeDiff: diff.diffCliTrees(before.tree, after.tree),
            catalogDiff: diff.diffCatalogs(before.catalog, after.catalog),
            detail: diff.detailParamCommands(after.catalog),
        });
        const report = diff.renderReport(input());
        const lines = report.split('\n');
        expectEq(p, 'first line', lines[0], '# Unity CLI re-measure: 1.3.0 → 1.4.0');
        for (const heading of ['## CLI command tree', '## Editor catalog', '### Commands with a `detail` parameter', '## What is new (fill in)']) {
            expectHas(p, 'heading', report, heading);
        }
        const rowStarts = [
            '| `wait` | CLI command |',
            '| `command --wait` | CLI option |',
            '| `close --save` | CLI option |',
            '| `asset refresh` | catalog command |',
            '| `scene open --save` | parameter |',
            '| `mayReloadDomain` | catalog field | true for: asset refresh, test run |',
        ];
        for (const start of rowStarts) {
            if (!lines.some(line => line.startsWith(start))) p.push(`no row starting with ${start}`);
        }
        if (diff.renderReport(input()) !== report) p.push('two renders differ');
        check('BRM-7 renderReport', p);
    }

    // BRM-8 CLI diff before → after: exit 0, report on stdout or in --report.
    {
        const p = [];
        const r = runCli(['diff', '--before', BEFORE, '--after', AFTER]);
        expectEq(p, 'exit', r.status, 0);
        if (!r.stdout.startsWith('# Unity CLI re-measure: 1.3.0 → 1.4.0')) p.push('stdout does not start with the header');
        expectHas(p, 'stdout', r.stdout, 'Every command with a `detail` parameter only reads.');
        const reportFile = path.join(tmp, 'r.md');
        const r2 = runCli(['diff', '--before', BEFORE, '--after', AFTER, '--report', reportFile]);
        expectEq(p, 'exit with --report', r2.status, 0);
        expectEq(p, 'stdout with --report', r2.stdout, '');
        const written = fs.existsSync(reportFile) ? fs.readFileSync(reportFile, 'utf8') : null;
        if (written !== r.stdout) p.push('report file differs from stdout');
        check('BRM-8 diff before → after', p);
    }

    // BRM-9 nothing to compare, missing --after.
    {
        const p = [];
        const empty = path.join(tmp, 'empty');
        fs.mkdirSync(empty);
        const r = runCli(['diff', '--before', empty, '--after', AFTER]);
        expectEq(p, 'exit empty', r.status, 1);
        expectHas(p, 'stderr empty', r.stderr, 'nothing to compare');
        const r2 = runCli(['diff', '--before', BEFORE]);
        expectEq(p, 'exit no --after', r2.status, 1);
        expectHas(p, 'stderr no --after', r2.stderr, 'Usage:');
        check('BRM-9 diff usage errors', p);
    }

    const findingLines = stdout => stdout.split('\n').filter(line => line.startsWith(`${RULES_REL}:`));

    // BRM-10 names against the after snapshot: four findings on line 13.
    {
        const p = [];
        const r = runCli(['names', '--snapshot', AFTER, RULES_FILE]);
        expectEq(p, 'exit', r.status, 4);
        const lines = r.stdout.trim().split('\n');
        expectEq(p, 'summary', lines[lines.length - 1],
            'names: 1 files, 11 invocations, 10 checked, 1 skipped, 0 not checked without a catalog, 0 allowed, 4 findings');
        expectEq(p, 'findings', findingLines(r.stdout), [
            `${RULES_REL}:13: unknown command scene opn — unity command scene opn --path X`,
            `${RULES_REL}:13: unknown parameter --detial of test status — unity command test status --detial failures`,
            `${RULES_REL}:13: unknown option --forever of unity wait ready — unity wait ready --forever`,
            `${RULES_REL}:13: unknown command unity frobnicate — unity frobnicate`,
        ]);
        check('BRM-10 names after → 4 findings', p);
    }

    // BRM-11 names against the before snapshot: ten findings.
    {
        const p = [];
        const r = runCli(['names', '--snapshot', BEFORE, RULES_FILE]);
        expectEq(p, 'exit', r.status, 4);
        const got = findingLines(r.stdout).map(line => {
            const m = line.match(/^[^:]+:(\d+): (.+?) — /);
            return m ? `${m[1]} ${m[2]}` : line;
        });
        expectEq(p, 'findings', got, [
            '3 unknown command unity wait',
            '3 unknown option --wait of unity command',
            '6 unknown parameter --save of scene open',
            '7 unknown parameter --root of scene get_hierarchy',
            '7 unknown parameter --depth of scene get_hierarchy',
            '10 unknown option --discard of unity close',
            '13 unknown command scene opn',
            '13 unknown parameter --detial of test status',
            '13 unknown command unity wait',
            '13 unknown command unity frobnicate',
        ]);
        check('BRM-11 names before → 10 findings', p);
    }

    // BRM-12 the allow list swallows the four intended findings.
    {
        const p = [];
        const allowFile = path.join(tmp, 'allow.txt');
        fs.writeFileSync(allowFile, [
            '# intended',
            'unity command scene opn --path X',
            'unity command test status --detial failures',
            'unity wait ready --forever',
            'unity frobnicate',
            '',
        ].join('\n'));
        const r = runCli(['names', '--snapshot', AFTER, '--allow', allowFile, RULES_FILE]);
        expectEq(p, 'exit', r.status, 0);
        expectHas(p, 'summary', r.stdout, '4 allowed, 0 findings');
        check('BRM-12 names --allow', p);
    }

    // BRM-13 snapshot through the fake binary: --compact refused, full tree, catalog; a closed editor → exit 2.
    {
        const p = [];
        const out = path.join(tmp, 'snap');
        const r = runCli(['snapshot', '--out', out, '--project-path', tmp, '--binary', FAKE_UNITY, '--verbose']);
        expectEq(p, 'exit', r.status, 0);
        const read = file => (fs.existsSync(path.join(out, file)) ? fs.readFileSync(path.join(out, file), 'utf8') : null);
        expectEq(p, 'cli-version.txt', read('cli-version.txt'), '1.4.0\n');
        try {
            expectEq(p, 'tree nodes', snapshots.flattenCliTree(JSON.parse(read('cli-tree.json'))).nodes.size, 5);
            expectEq(p, 'catalog commands', snapshots.flattenCatalog(JSON.parse(read('catalog.json'))).size, 7);
        } catch (err) {
            p.push(`snapshot files: ${err.message}`);
        }
        expectHas(p, 'stderr', r.stderr, '[INFO][bridge-remeasure] this CLI does not take --compact; taking the full tree');
        expectEq(p, 'stdout', r.stdout, `snapshot: ${out} (CLI 1.4.0, 5 nodes, 7 catalog commands)\n`);

        const out2 = path.join(tmp, 'snap-closed');
        const r2 = runCli(['snapshot', '--out', out2, '--project-path', tmp, '--binary', FAKE_UNITY],
            { ...process.env, FAKE_UNITY_NO_EDITOR: '1' });
        expectEq(p, 'exit closed editor', r2.status, 2);
        expectHas(p, 'stderr closed editor', r2.stderr, 'unity command --detail full failed: exit 12');
        if (fs.existsSync(path.join(out2, 'catalog.json'))) p.push('catalog.json written for a closed editor');
        check('BRM-13 snapshot through a fake binary', p);
    }

    // BRM-14 extractInvocations and tokenize.
    {
        const p = [];
        const found = names.extractInvocations(fs.readFileSync(RULES_FILE, 'utf8'));
        expectEq(p, 'count', found.length, 11);
        expectEq(p, 'lines', found.map(i => i.line), [3, 3, 6, 7, 8, 9, 10, 13, 13, 13, 13]);
        const line6 = found.find(i => i.line === 6);
        if (!line6 || line6.text.includes('# saves first')) p.push('line 6 keeps the shell comment');
        const line8 = found.find(i => i.line === 8);
        if (!line8 || !line8.text.startsWith('unity status')) p.push('line 8 does not start with unity status');
        if (found.some(i => i.text.includes('```'))) p.push('a fence produced an invocation');
        expectEq(p, 'tokenize', names.tokenize('unity close "<project>" --discard'.slice(6)), ['close', '<project>', '--discard']);
        check('BRM-14 extractInvocations', p);
    }

    // A small tree in memory for BRM-15…BRM-17: an aliased command with an aliased subcommand, a command whose
    // option takes a value, and global options in the --compact place. No catalog: only the CLI tree is checked.
    const aliasTree = snapshots.flattenCliTree({
        globalOptions: [{ long: '--format', valuePlaceholder: '<format>' }, { long: '--proxy-disable' }],
        commands: [
            { name: 'license', path: 'license', aliases: ['licenses'], options: [], subcommands: [
                { name: 'list', path: 'license list', aliases: ['ls'], options: [{ long: '--all' }] },
            ] },
            { name: 'releases', path: 'releases', aliases: [], options: [{ long: '--limit', valuePlaceholder: '<n>' }] },
            { name: 'build', path: 'build', aliases: [], options: [{ long: '--accelerator' }] },
        ],
    });
    const aliasSnapshot = { dir: '(memory)', version: null, tree: aliasTree, catalog: null };
    const findingsOf = text => names.checkInvocation(names.tokenize(text).slice(1), aliasSnapshot).findings;

    // BRM-15 an alias of a command or a subcommand is that command; an unknown name is still a finding.
    {
        const p = [];
        expectEq(p, 'licenses', findingsOf('unity licenses'), []);
        expectEq(p, 'licenses --format json', findingsOf('unity licenses --format json'), []);
        expectEq(p, 'license ls --all', findingsOf('unity license ls --all'), []);
        expectEq(p, 'licenses ls --all', findingsOf('unity licenses ls --all'), []);
        expectEq(p, 'licenses ls --none', findingsOf('unity licenses ls --none'), ['unknown option --none of unity license list']);
        expectEq(p, 'licence', findingsOf('unity licence'), ['unknown command unity licence']);
        check('BRM-15 names: aliases', p);
    }

    // BRM-16 --help and -h are options of every command, as in the CLI itself.
    {
        const p = [];
        expectEq(p, 'releases --help', findingsOf('unity releases --help'), []);
        expectEq(p, 'license list -h', findingsOf('unity license list -h'), []);
        expectEq(p, 'licenses --help', findingsOf('unity licenses --help'), []);
        expectEq(p, 'command --help (after tree)', names.checkInvocation(['command', '--help'], after).findings, []);
        check('BRM-16 names: implicit --help', p);
    }

    // BRM-17 global options before the command: consumed with their values, then the command is checked.
    {
        const p = [];
        expectEq(p, 'proxy-disable releases --limit 1', findingsOf('unity --proxy-disable releases --limit 1'), []);
        expectEq(p, 'format json releases', findingsOf('unity --format json releases --limit 1'), []);
        expectEq(p, 'proxy-disable releases --nope', findingsOf('unity --proxy-disable releases --nope'), ['unknown option --nope of unity releases']);
        expectEq(p, 'accelerator build', findingsOf('unity --accelerator build'), ['unknown option --accelerator of unity']);
        expectEq(p, '--version', findingsOf('unity --version'), []);
        check('BRM-17 names: global options before the command', p);
    }
} catch (err) {
    fail('BRM-run', err.stack ?? err.message);
} finally {
    fs.rmSync(tmp, { recursive: true, force: true });
}

if (passed === 0 && PLANNED > 0) fail('BRM-count', `no check passed out of ${PLANNED}`);
console.log(`\nbridge-remeasure: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
