// Parsing of the snapshots the re-measure helper takes: the envelope of the Unity CLI, the CLI command tree,
// the editor catalog and the folder of one snapshot. Pure functions: nothing here prints.

import fs from 'node:fs';
import path from 'node:path';
import { FILES } from './constants.mjs';

export class SnapshotError extends Error {
    constructor(message) {
        super(message);
        this.name = 'SnapshotError';
    }
}

/** The `data` of a CLI envelope (`{ success, data, … }`), or the value itself when it is a bare value. */
export function unwrapEnvelope(json) {
    if (typeof json?.success === 'boolean' && Object.prototype.hasOwnProperty.call(json, 'data')) {
        return json.data;
    }
    return json;
}

/** Whether an option takes a value: `<…>` → required, `[…]` → optional, no placeholder → none. */
export function valueKind(placeholder) {
    if (placeholder === undefined || placeholder === null) return 'none';
    const text = String(placeholder);
    if (text.startsWith('[')) return 'optional';
    return 'required';
}

function optionMap(options) {
    const map = new Map();
    if (!Array.isArray(options)) return map;
    for (const option of options) {
        if (typeof option?.long !== 'string') continue;
        map.set(option.long, {
            takes: valueKind(option.valuePlaceholder),
            description: typeof option.description === 'string' ? option.description : '',
        });
    }
    return map;
}

/** The CLI command tree as flat maps: nodes by path, aliases (alias path → path), the global options and the exit codes. */
export function flattenCliTree(json) {
    const data = unwrapEnvelope(json);
    if (!Array.isArray(data?.commands)) {
        throw new SnapshotError('the CLI tree has no commands array');
    }
    const nodes = new Map();
    const aliases = new Map();
    const visit = node => {
        if (!node || typeof node.path !== 'string') return;
        nodes.set(node.path, {
            description: typeof node.description === 'string' ? node.description : '',
            options: optionMap(node.options),
        });
        // An alias replaces the last word of the path: `license` → `licenses`, `editors install-path` → `editors ip`.
        const parent = node.path.includes(' ') ? node.path.slice(0, node.path.lastIndexOf(' ') + 1) : '';
        for (const alias of Array.isArray(node.aliases) ? node.aliases : []) {
            if (typeof alias === 'string' && alias !== '') aliases.set(parent + alias, node.path);
        }
        if (Array.isArray(node.subcommands)) {
            for (const child of node.subcommands) visit(child);
        }
    };
    for (const node of data.commands) visit(node);

    // The --compact form carries the global options once at the top; the full form repeats them on every node.
    const globalSource = Array.isArray(data.globalOptions) ? data.globalOptions : data.commands[0]?.globalOptions;
    const globalOptions = optionMap(globalSource);

    const exitCodes = new Map();
    for (const entry of Array.isArray(data.exitCodes) ? data.exitCodes : []) {
        if (typeof entry?.code !== 'number') continue;
        const errorCodes = Array.isArray(entry.errorCodes) ? [...entry.errorCodes].map(String) : [];
        errorCodes.sort((a, b) => a.localeCompare(b, 'en'));
        exitCodes.set(entry.code, { name: typeof entry.name === 'string' ? entry.name : '', errorCodes });
    }
    return { nodes, aliases, globalOptions, exitCodes };
}

/** The editor catalog by command: group, name, description, parameters and every boolean field of the entry. */
export function flattenCatalog(json) {
    const data = unwrapEnvelope(json);
    if (!Array.isArray(data?.commands)) {
        throw new SnapshotError('the catalog has no commands array');
    }
    const catalog = new Map();
    for (const entry of data.commands) {
        if (typeof entry?.command !== 'string') continue;
        const params = new Map();
        for (const parameter of Array.isArray(entry.parameters) ? entry.parameters : []) {
            if (typeof parameter?.name !== 'string') continue;
            params.set(parameter.name, {
                type: typeof parameter.type === 'string' ? parameter.type : '',
                required: parameter.required === true,
                description: typeof parameter.description === 'string' ? parameter.description : '',
            });
        }
        const flags = {};
        for (const [key, value] of Object.entries(entry)) {
            if (typeof value === 'boolean') flags[key] = value;
        }
        catalog.set(entry.command, {
            group: typeof entry.group === 'string' ? entry.group : '',
            name: typeof entry.name === 'string' ? entry.name : '',
            description: typeof entry.description === 'string' ? entry.description : '',
            params,
            flags,
        });
    }
    return catalog;
}

/** The set of catalog groups (`scene`, `editor.playmode`, …). */
export function catalogGroups(catalog) {
    const groups = new Set();
    for (const entry of catalog.values()) {
        if (entry.group) groups.add(entry.group);
    }
    return groups;
}

function readJsonFile(file, flatten) {
    let text;
    try {
        text = fs.readFileSync(file, 'utf8');
    } catch (err) {
        if (err.code === 'ENOENT') return null;
        throw new SnapshotError(`${file}: ${err.message}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        throw new SnapshotError(`${file}: ${err.message}`);
    }
    try {
        return flatten(parsed);
    } catch (err) {
        throw new SnapshotError(`${file}: ${err.message}`);
    }
}

/** One snapshot folder; each of the three files is optional (a missing file reads as null). */
export function readSnapshot(dir) {
    const versionFile = path.join(dir, FILES.VERSION);
    let version = null;
    try {
        const text = fs.readFileSync(versionFile, 'utf8');
        version = text.split(/\r?\n/)[0].trim() || null;
    } catch (err) {
        if (err.code !== 'ENOENT') throw new SnapshotError(`${versionFile}: ${err.message}`);
    }
    const tree = readJsonFile(path.join(dir, FILES.TREE), flattenCliTree);
    const catalog = readJsonFile(path.join(dir, FILES.CATALOG), flattenCatalog);
    return { dir, version, tree, catalog };
}
