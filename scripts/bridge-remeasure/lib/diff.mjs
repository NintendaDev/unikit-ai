// Diffs of two snapshots of the Unity CLI bridge and the Markdown report of a re-measure.
// Pure functions with a deterministic order: names sort with localeCompare('en'), exit codes by number.

import {
    DESCRIPTION_MAX_CHARS,
    DETAIL_PARAMETER,
    EMPTY_CELL,
    FILES,
    REPORTED_FLAGS,
    UNREPORTED_FLAGS,
} from './constants.mjs';

const byName = (a, b) => a.localeCompare(b, 'en');

function sortedKeys(map) {
    return [...map.keys()].sort(byName);
}

function setDiff(beforeKeys, afterKeys) {
    const before = new Set(beforeKeys);
    const after = new Set(afterKeys);
    return {
        added: [...after].filter(k => !before.has(k)).sort(byName),
        removed: [...before].filter(k => !after.has(k)).sort(byName),
    };
}

function sameExitCode(a, b) {
    return a.name === b.name && JSON.stringify(a.errorCodes) === JSON.stringify(b.errorCodes);
}

/** Nodes, options of the nodes present in both trees, and exit codes. */
export function diffCliTrees(before, after) {
    const nodes = setDiff(before.nodes.keys(), after.nodes.keys());
    const changedOptions = [];
    for (const nodePath of sortedKeys(after.nodes)) {
        const old = before.nodes.get(nodePath);
        if (!old) continue;
        const { added, removed } = setDiff(old.options.keys(), after.nodes.get(nodePath).options.keys());
        if (added.length || removed.length) changedOptions.push({ path: nodePath, added, removed });
    }
    const codes = [...new Set([...before.exitCodes.keys(), ...after.exitCodes.keys()])].sort((a, b) => a - b);
    const changedExitCodes = [];
    for (const code of codes) {
        const b = before.exitCodes.get(code) ?? null;
        const a = after.exitCodes.get(code) ?? null;
        if (b && a && sameExitCode(b, a)) continue;
        changedExitCodes.push({ code, before: b, after: a });
    }
    return { addedNodes: nodes.added, removedNodes: nodes.removed, changedOptions, changedExitCodes };
}

/** Commands, parameters of the commands present in both catalogs, and every boolean field of their entries. */
export function diffCatalogs(before, after) {
    const commands = setDiff(before.keys(), after.keys());
    const addedCommands = commands.added.map(command => {
        const entry = after.get(command);
        return { command, description: entry.description, flags: { ...entry.flags } };
    });
    const changedParams = [];
    const changedFlags = [];
    for (const command of sortedKeys(after)) {
        const old = before.get(command);
        if (!old) continue;
        const now = after.get(command);
        const { added, removed } = setDiff(old.params.keys(), now.params.keys());
        if (added.length || removed.length) changedParams.push({ command, added, removed });
        const fields = [...new Set([...Object.keys(old.flags), ...Object.keys(now.flags)])].sort(byName);
        for (const field of fields) {
            if (old.flags[field] !== now.flags[field]) {
                changedFlags.push({ command, field, before: old.flags[field], after: now.flags[field] });
            }
        }
    }
    return { addedCommands, removedCommands: commands.removed, changedParams, changedFlags };
}

/** Commands that take a `detail` parameter: the planner's grant `command --detail compact` reaches them. */
export function detailParamCommands(catalog) {
    const result = [];
    for (const command of sortedKeys(catalog)) {
        const entry = catalog.get(command);
        if (entry.params.has(DETAIL_PARAMETER)) result.push({ command, readOnly: entry.flags.readOnly });
    }
    return result;
}

/** The first sentence of a description, cut to DESCRIPTION_MAX_CHARS characters. */
export function shortDescription(text) {
    const source = String(text ?? '').replace(/\s+/g, ' ').trim();
    const end = source.indexOf('. ');
    const sentence = end >= 0 ? source.slice(0, end + 1) : source;
    if (sentence.length <= DESCRIPTION_MAX_CHARS) return sentence;
    return `${sentence.slice(0, DESCRIPTION_MAX_CHARS - 1)}…`;
}

const code = text => `\`${text}\``;
const cell = text => String(text).replace(/\|/g, '\\|');
const list = items => (items.length ? items.map(code).join(', ') : EMPTY_CELL);
const inline = items => (items.length ? items.map(code).join(', ') : 'none');
const flagValue = value => (value === undefined ? EMPTY_CELL : String(value));

function exitCell(entry) {
    if (!entry) return EMPTY_CELL;
    return entry.errorCodes.length ? `${entry.name}: ${entry.errorCodes.join(', ')}` : entry.name;
}

function reportedFlags(flags) {
    const names = [...REPORTED_FLAGS.filter(f => f in flags)];
    for (const field of Object.keys(flags).sort(byName)) {
        if (!REPORTED_FLAGS.includes(field) && !UNREPORTED_FLAGS.includes(field)) names.push(field);
    }
    return names.map(f => `${f} ${flags[f]}`).join(', ');
}

function missingLine(before, after, file, key) {
    const dir = before[key] ? after.dir : before.dir;
    return `- not compared: ${file} is missing in ${dir}`;
}

function treeSection(before, after, treeDiff) {
    const lines = ['## CLI command tree', ''];
    if (!treeDiff) {
        lines.push(missingLine(before, after, FILES.TREE, 'tree'));
        return lines;
    }
    lines.push(`- Nodes: ${before.tree.nodes.size} → ${after.tree.nodes.size}`);
    lines.push(`- Added: ${inline(treeDiff.addedNodes)}`);
    lines.push(`- Removed: ${inline(treeDiff.removedNodes)}`, '');
    if (treeDiff.changedOptions.length) {
        lines.push('| command | added options | removed options |', '|---|---|---|');
        for (const row of treeDiff.changedOptions) {
            lines.push(`| ${code(row.path)} | ${list(row.added)} | ${list(row.removed)} |`);
        }
    } else {
        lines.push('- No changed options.');
    }
    lines.push('');
    if (treeDiff.changedExitCodes.length) {
        lines.push('| exit | before | after |', '|---|---|---|');
        for (const row of treeDiff.changedExitCodes) {
            lines.push(`| ${row.code} | ${cell(exitCell(row.before))} | ${cell(exitCell(row.after))} |`);
        }
    } else {
        lines.push('- Exit codes unchanged.');
    }
    return lines;
}

function catalogSection(before, after, catalogDiff) {
    const lines = ['## Editor catalog', ''];
    if (!catalogDiff) {
        lines.push(missingLine(before, after, FILES.CATALOG, 'catalog'));
        return lines;
    }
    const added = catalogDiff.addedCommands.map(c => `${code(c.command)} (${reportedFlags(c.flags)})`);
    lines.push(`- Commands: ${before.catalog.size} → ${after.catalog.size}`);
    lines.push(`- Added: ${added.length ? added.join(', ') : 'none'}`);
    lines.push(`- Removed: ${inline(catalogDiff.removedCommands)}`, '');
    if (catalogDiff.changedParams.length) {
        lines.push('| command | added parameters | removed parameters |', '|---|---|---|');
        for (const row of catalogDiff.changedParams) {
            lines.push(`| ${code(row.command)} | ${list(row.added)} | ${list(row.removed)} |`);
        }
    } else {
        lines.push('- No changed parameters.');
    }
    lines.push('');
    if (catalogDiff.changedFlags.length) {
        lines.push('| command | field | before | after |', '|---|---|---|---|');
        for (const row of catalogDiff.changedFlags) {
            lines.push(`| ${code(row.command)} | ${row.field} | ${flagValue(row.before)} | ${flagValue(row.after)} |`);
        }
    } else {
        lines.push('- No changed boolean fields.');
    }
    return lines;
}

function detailSection(before, after, detail) {
    const lines = [`### Commands with a \`${DETAIL_PARAMETER}\` parameter`, ''];
    if (!detail) {
        lines.push(`- not compared: ${FILES.CATALOG} is missing in ${after.dir}`);
        return lines;
    }
    if (detail.length) {
        lines.push('| command | readOnly |', '|---|---|');
        for (const row of detail) lines.push(`| ${code(row.command)} | ${flagValue(row.readOnly)} |`);
    } else {
        lines.push(`- No command has a \`${DETAIL_PARAMETER}\` parameter.`);
    }
    lines.push('');
    const widened = detail.filter(row => row.readOnly !== true).map(row => row.command);
    lines.push(widened.length
        ? `NOT READ-ONLY: ${widened.map(code).join(', ')} — the planner's grant (\`command --detail compact\`) would widen.`
        : `Every command with a \`${DETAIL_PARAMETER}\` parameter only reads.`);
    return lines;
}

/** Rows of the "What is new" table: added nodes, options, commands, parameters and new boolean fields. */
export function whatIsNewRows({ before, after, treeDiff, catalogDiff }) {
    const rows = [];
    const row = (item, kind, what) => rows.push(`| ${code(item)} | ${kind} | ${cell(what)} | | | |`);
    if (treeDiff) {
        for (const nodePath of treeDiff.addedNodes) row(nodePath, 'CLI command', shortDescription(after.tree.nodes.get(nodePath).description));
        for (const change of treeDiff.changedOptions) {
            const options = after.tree.nodes.get(change.path).options;
            for (const option of change.added) row(`${change.path} ${option}`, 'CLI option', shortDescription(options.get(option).description));
        }
    }
    if (catalogDiff) {
        for (const added of catalogDiff.addedCommands) row(added.command, 'catalog command', shortDescription(added.description));
        for (const change of catalogDiff.changedParams) {
            const params = after.catalog.get(change.command).params;
            for (const param of change.added) row(`${change.command} --${param}`, 'parameter', shortDescription(params.get(param).description));
        }
        const known = new Set();
        for (const entry of before.catalog.values()) for (const field of Object.keys(entry.flags)) known.add(field);
        const fresh = new Map();
        for (const command of sortedKeys(after.catalog)) {
            for (const [field, value] of Object.entries(after.catalog.get(command).flags)) {
                if (known.has(field)) continue;
                if (!fresh.has(field)) fresh.set(field, []);
                if (value === true) fresh.get(field).push(command);
            }
        }
        for (const field of sortedKeys(fresh)) row(field, 'catalog field', `true for: ${fresh.get(field).join(', ')}`);
    }
    return rows;
}

/** The whole Markdown report. A section whose file is missing in either snapshot says so in one line. */
export function renderReport({ before, after, treeDiff, catalogDiff, detail }) {
    const lines = [`# Unity CLI re-measure: ${before.version ?? 'unknown'} → ${after.version ?? 'unknown'}`, ''];
    lines.push(...treeSection(before, after, treeDiff), '');
    lines.push(...catalogSection(before, after, catalogDiff), '');
    lines.push(...detailSection(before, after, detail), '');
    lines.push('## What is new (fill in)', '');
    lines.push('| item | kind | what it does | usefulness | probed | destination |', '|---|---|---|---|---|---|');
    const rows = whatIsNewRows({ before, after, treeDiff, catalogDiff });
    lines.push(...(rows.length ? rows : ['| none | | | | | |']));
    return `${lines.join('\n')}\n`;
}
