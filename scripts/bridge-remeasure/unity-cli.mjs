#!/usr/bin/env node
// Re-measure helper of the Unity CLI bridge: `snapshot` takes the CLI version, the CLI command tree and the catalog
// of an open editor; `diff` compares two snapshots into a Markdown report with the read-only check of `detail`;
// `names` checks the `unity …` calls written in Markdown rules against a snapshot. See docs/maintainers/bridge-remeasure.md.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import {
    CATALOG_ARGS,
    CLI_EXIT_BAD_ARGS,
    DEFAULT_BINARY,
    EXIT,
    FILES,
    LOG_COMPONENT,
    MAX_BUFFER_BYTES,
    PROJECT_FLAG,
    SCRIPT_BINARY_EXTENSIONS,
    TREE_ARGS,
    TREE_COMPACT_FLAG,
    VERSION_ARGS,
} from './lib/constants.mjs';
import { SnapshotError, flattenCatalog, flattenCliTree, readSnapshot } from './lib/snapshots.mjs';
import { detailParamCommands, diffCatalogs, diffCliTrees, renderReport } from './lib/diff.mjs';
import { checkFiles } from './lib/names.mjs';

const USAGE = `Usage: node scripts/bridge-remeasure/unity-cli.mjs <command> [options]

Commands:
  snapshot --out <dir> [--project-path <path>] [--binary <file>] [--verbose]
      Write cli-version.txt and cli-tree.json into <dir>; with --project-path also catalog.json
      (the catalog of the editor that has the project open).
  diff --before <dir> --after <dir> [--report <file>] [--verbose]
      Compare two snapshots and print a Markdown report (or write it to --report).
  names --snapshot <dir> [--allow <file>] <path>... [--verbose]
      Check the unity calls written in the Markdown files and folders against a snapshot.

Exit codes: 0 ok · 1 usage or input · 2 a CLI call of snapshot failed · 3 a command with a detail
parameter does not only read · 4 the name check has findings.
`;

const OPTIONS = {
    out: { type: 'string' },
    'project-path': { type: 'string' },
    binary: { type: 'string' },
    before: { type: 'string' },
    after: { type: 'string' },
    report: { type: 'string' },
    snapshot: { type: 'string' },
    allow: { type: 'string' },
    verbose: { type: 'boolean' },
    help: { type: 'boolean' },
};

let verbose = false;
const log = {
    info: msg => { if (verbose) process.stderr.write(`[INFO][${LOG_COMPONENT}] ${msg}\n`); },
    warn: msg => process.stderr.write(`[WARN][${LOG_COMPONENT}] ${msg}\n`),
    error: msg => process.stderr.write(`[ERROR][${LOG_COMPONENT}] ${msg}\n`),
};

function usageError(message) {
    if (message) process.stderr.write(`${message}\n\n`);
    process.stderr.write(USAGE);
    process.exit(EXIT.USAGE);
}

const firstLine = text => String(text ?? '').split(/\r?\n/).find(line => line.trim() !== '')?.trim() ?? '';

function envelopeCode(stdout) {
    try {
        return JSON.parse(stdout)?.errors?.[0]?.code ?? '';
    } catch {
        return '';
    }
}

function runUnity(binary, args) {
    const isScript = SCRIPT_BINARY_EXTENSIONS.some(ext => binary.endsWith(ext));
    const command = isScript ? process.execPath : binary;
    const argv = isScript ? [binary, ...args] : [...args];
    log.info(`run unity ${args.join(' ')}`);
    const result = spawnSync(command, argv, { encoding: 'utf8', maxBuffer: MAX_BUFFER_BYTES, shell: false, windowsHide: true });
    if (result.error?.code === 'ENOENT') {
        log.error(`the binary ${binary} was not found on PATH`);
        process.exit(EXIT.SNAPSHOT_FAILED);
    }
    log.info(`exit ${result.status}, ${Buffer.byteLength(result.stdout ?? '', 'utf8')} bytes`);
    return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', error: result.error };
}

function failedCall(label, result) {
    const reason = result.error ? result.error.message : firstLine(result.stderr) || envelopeCode(result.stdout);
    log.error(`${label} failed: exit ${result.status}: ${reason}`);
    process.exit(EXIT.SNAPSHOT_FAILED);
}

function parsedOrFail(label, stdout, flatten) {
    try {
        const parsed = JSON.parse(stdout);
        const flat = flatten(parsed);
        return { parsed, flat };
    } catch (err) {
        log.error(`${label}: ${err.message}`);
        process.exit(EXIT.SNAPSHOT_FAILED);
    }
}

function writeFile(file, text) {
    fs.writeFileSync(file, text);
    log.info(`wrote ${file}`);
}

function runSnapshot(values) {
    if (!values.out) usageError('snapshot needs --out <dir>');
    const out = values.out;
    const binary = values.binary ?? DEFAULT_BINARY;
    fs.mkdirSync(out, { recursive: true });

    const version = runUnity(binary, VERSION_ARGS);
    if (version.status !== 0 || version.error) failedCall('unity --version', version);
    const versionText = version.stdout.trim();
    writeFile(path.join(out, FILES.VERSION), `${versionText}\n`);

    let tree = runUnity(binary, [...TREE_ARGS, TREE_COMPACT_FLAG]);
    if (tree.status === CLI_EXIT_BAD_ARGS) {
        log.info(`this CLI does not take ${TREE_COMPACT_FLAG}; taking the full tree`);
        tree = runUnity(binary, [...TREE_ARGS]);
    }
    if (tree.status !== 0 || tree.error) failedCall('unity commands', tree);
    const treeData = parsedOrFail('unity commands', tree.stdout, flattenCliTree);
    writeFile(path.join(out, FILES.TREE), `${JSON.stringify(treeData.parsed, null, 2)}\n`);

    let summary = `snapshot: ${out} (CLI ${versionText}, ${treeData.flat.nodes.size} nodes`;
    const project = values['project-path'];
    if (project) {
        const catalog = runUnity(binary, [...CATALOG_ARGS, PROJECT_FLAG, project]);
        if (catalog.status !== 0 || catalog.error) failedCall('unity command --detail full', catalog);
        const catalogData = parsedOrFail('unity command --detail full', catalog.stdout, flattenCatalog);
        writeFile(path.join(out, FILES.CATALOG), `${JSON.stringify(catalogData.parsed, null, 2)}\n`);
        summary += `, ${catalogData.flat.size} catalog commands`;
    } else {
        log.info(`no ${PROJECT_FLAG}: the catalog was not taken`);
    }
    process.stdout.write(`${summary})\n`);
    return EXIT.OK;
}

function readSnapshotOrExit(dir) {
    try {
        return readSnapshot(dir);
    } catch (err) {
        if (err instanceof SnapshotError) {
            log.error(err.message);
            process.exit(EXIT.USAGE);
        }
        throw err;
    }
}

function runDiff(values) {
    if (!values.before || !values.after) usageError('diff needs --before <dir> and --after <dir>');
    const before = readSnapshotOrExit(values.before);
    const after = readSnapshotOrExit(values.after);
    log.info(`before ${before.dir}: version ${before.version}, tree ${Boolean(before.tree)}, catalog ${Boolean(before.catalog)}`);
    log.info(`after ${after.dir}: version ${after.version}, tree ${Boolean(after.tree)}, catalog ${Boolean(after.catalog)}`);
    const comparable = (before.tree && after.tree) || (before.catalog && after.catalog);
    if (!comparable) {
        log.error(`nothing to compare: neither snapshot pair has ${FILES.TREE} or ${FILES.CATALOG}`);
        return EXIT.USAGE;
    }
    const treeDiff = before.tree && after.tree ? diffCliTrees(before.tree, after.tree) : null;
    const catalogDiff = before.catalog && after.catalog ? diffCatalogs(before.catalog, after.catalog) : null;
    let detail = null;
    if (after.catalog) detail = detailParamCommands(after.catalog);
    else log.warn(`no ${FILES.CATALOG} in ${after.dir}: the detail check did not run`);

    const report = renderReport({ before, after, treeDiff, catalogDiff, detail });
    if (values.report) {
        writeFile(values.report, report);
        log.info(`report written to ${values.report}`);
    } else {
        process.stdout.write(report);
    }
    const widened = (detail ?? []).filter(row => row.readOnly !== true).map(row => row.command);
    if (widened.length) {
        log.warn(`a command with a detail parameter does not only read: ${widened.join(', ')}`);
        return EXIT.DETAIL_NOT_READ_ONLY;
    }
    return EXIT.OK;
}

function readAllowList(file) {
    const allow = new Set();
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
        const text = line.trim();
        if (text === '' || text.startsWith('#')) continue;
        allow.add(text);
    }
    log.info(`allow list ${file}: ${allow.size} calls`);
    return allow;
}

const displayPath = file => path.relative(process.cwd(), file).split(path.sep).join('/');

function runNames(values, positionals) {
    if (!values.snapshot) usageError('names needs --snapshot <dir>');
    if (positionals.length === 0) usageError('names needs at least one Markdown file or folder');
    const snapshot = readSnapshotOrExit(values.snapshot);
    if (!snapshot.tree) {
        log.error(`no ${FILES.TREE} in ${values.snapshot}: nothing to check the calls against`);
        return EXIT.USAGE;
    }
    if (!snapshot.catalog) log.warn(`no ${FILES.CATALOG} in ${values.snapshot}: the names of unity command were not checked`);
    log.info(`tree: ${snapshot.tree.nodes.size} commands, ${snapshot.tree.aliases.size} aliases; --help and -h accepted everywhere`);
    const allow = values.allow ? readAllowList(values.allow) : new Set();
    for (const p of positionals) {
        if (!fs.existsSync(p)) {
            log.error(`${p}: no such file or folder`);
            return EXIT.USAGE;
        }
    }
    const result = checkFiles(positionals, snapshot, allow);
    for (const f of result.findings) {
        process.stdout.write(`${displayPath(f.file)}:${f.line}: ${f.finding} — ${f.text}\n`);
    }
    process.stdout.write(`names: ${result.files} files, ${result.invocations} invocations, ${result.checked} checked, `
        + `${result.skipped} skipped, ${result.skippedNoCatalog} not checked without a catalog, `
        + `${result.allowed} allowed, ${result.findings.length} findings\n`);
    return result.findings.length ? EXIT.NAME_FINDINGS : EXIT.OK;
}

function main() {
    let parsed;
    try {
        parsed = parseArgs({ args: process.argv.slice(2), options: OPTIONS, strict: true, allowPositionals: true });
    } catch (err) {
        usageError(err.message);
    }
    const { values, positionals } = parsed;
    verbose = values.verbose === true;
    if (values.help) {
        process.stdout.write(USAGE);
        return EXIT.OK;
    }
    const [command, ...rest] = positionals;
    log.info(`command ${command ?? '(none)'}`);
    switch (command) {
        case 'snapshot': return runSnapshot(values);
        case 'diff': return runDiff(values);
        case 'names': return runNames(values, rest);
        default: return usageError(command ? `unknown command: ${command}` : 'no command given');
    }
}

try {
    process.exit(main());
} catch (err) {
    log.error(err?.message ?? String(err));
    process.exit(EXIT.USAGE);
}
