// The name check of the re-measure helper: finds `unity …` calls written in Markdown (code blocks and inline code)
// and checks their commands, options and editor parameters against a snapshot. Pure functions: nothing here prints.

import fs from 'node:fs';
import path from 'node:path';
import { HELP_FLAGS, PIPELINE_COMMAND_NODE, PLACEHOLDER_PATTERN, ROOT_FLAGS } from './constants.mjs';
import { catalogGroups } from './snapshots.mjs';

const FENCE_PATTERN = /^\s*(```|~~~)/;
const INLINE_CODE_PATTERN = /`([^`]+)`/g;
const CHAIN_SPLIT_PATTERN = /\s(?:&&|\|\||\||;)\s/;
const INVOCATION_PATTERN = /(?:^|\s)(unity\s.*)$/;
const MARKDOWN_EXTENSION = '.md';
const BOOLEAN_TYPE = 'Boolean';
const BOOLEAN_VALUES = new Set(['true', 'false']);
const OPTION_SEPARATOR = '--';

/** The line without a shell comment: everything from the first ` #` outside single and double quotes. */
export function stripShellComment(line) {
    let quote = null;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (quote) {
            if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === '#' && i > 0 && /\s/.test(line[i - 1])) return line.slice(0, i - 1);
    }
    return line;
}

/** The text of every inline code span of a line. */
export function inlineCodeSpans(line) {
    return [...line.matchAll(INLINE_CODE_PATTERN)].map(m => m[1]);
}

/** Every `unity …` call of a Markdown text, with its line number (from 1). */
export function extractInvocations(markdown) {
    const result = [];
    let inBlock = false;
    const lines = String(markdown).split(/\r?\n/);
    lines.forEach((line, index) => {
        if (FENCE_PATTERN.test(line)) {
            inBlock = !inBlock;
            return;
        }
        const pieces = inBlock ? [stripShellComment(line)] : inlineCodeSpans(line);
        for (const piece of pieces) {
            for (const part of piece.split(CHAIN_SPLIT_PATTERN)) {
                const match = part.match(INVOCATION_PATTERN);
                if (match) result.push({ line: index + 1, text: match[1].trim() });
            }
        }
    });
    return result;
}

/** Whitespace-separated tokens; '…' and "…" are one token each, without the quotes. */
export function tokenize(text) {
    const tokens = [];
    let current = '';
    let started = false;
    let quote = null;
    for (const ch of String(text)) {
        if (quote) {
            if (ch === quote) quote = null;
            else current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            started = true;
            continue;
        }
        if (/\s/.test(ch)) {
            if (started) tokens.push(current);
            current = '';
            started = false;
            continue;
        }
        current += ch;
        started = true;
    }
    if (started) tokens.push(current);
    return tokens;
}

const optionName = token => token.split('=')[0];

function takesOf(snapshot, options, name) {
    if (HELP_FLAGS.includes(name)) return 'none';
    return options?.get(name)?.takes ?? snapshot.tree.globalOptions.get(name)?.takes;
}

/** The path of the command a word names under `base` ('' for the top), through an alias if need be; undefined if none. */
function resolveNode(tree, base, word) {
    const candidate = base ? `${base} ${word}` : word;
    if (tree.nodes.has(candidate)) return candidate;
    return tree.aliases?.get(candidate);
}

/** How many extra tokens an option consumes as its value (0 or 1). */
function valueTokens(takes, token, next) {
    if (token.includes('=')) return 0;
    if (takes === 'required') return 1;
    if (takes === 'optional' && next !== undefined && !next.startsWith('-')) return 1;
    return 0;
}

function checkPipelineCommand(rest, snapshot) {
    const findings = [];
    const node = snapshot.tree.nodes.get(PIPELINE_COMMAND_NODE);
    const catalog = snapshot.catalog;
    let i = 0;
    while (i < rest.length && rest[i].startsWith('-') && rest[i] !== OPTION_SEPARATOR) {
        const name = optionName(rest[i]);
        const takes = takesOf(snapshot, node.options, name);
        if (takes === undefined) {
            findings.push(`unknown option ${name} of unity command`);
            i++;
        } else {
            i += 1 + valueTokens(takes, rest[i], rest[i + 1]);
        }
    }
    if (i >= rest.length || rest[i] === OPTION_SEPARATOR) return { status: 'checked', findings };
    if (!catalog) return { status: 'skipped-no-catalog', findings };

    const a = rest[i];
    const b = rest[i + 1] !== undefined && !rest[i + 1].startsWith('-') ? rest[i + 1] : undefined;
    if (PLACEHOLDER_PATTERN.test(a) || (b !== undefined && PLACEHOLDER_PATTERN.test(b))) {
        return { status: 'skipped', findings };
    }
    let cmd;
    let name;
    let j;
    if (b !== undefined && catalog.has(`${a} ${b}`)) {
        name = `${a} ${b}`;
        cmd = catalog.get(name);
        j = i + 2;
    } else if (b === undefined && catalogGroups(catalog).has(a)) {
        cmd = null;
        name = a;
        j = i + 1;
    } else {
        findings.push(`unknown command ${b === undefined ? a : `${a} ${b}`}`);
        return { status: 'checked', findings };
    }

    let afterSeparator = false;
    for (let k = j; k < rest.length; k++) {
        const t = rest[k];
        if (t === OPTION_SEPARATOR) {
            afterSeparator = true;
            continue;
        }
        if (!t.startsWith('--') || PLACEHOLDER_PATTERN.test(t)) continue;
        const p = t.slice(2).split('=')[0];
        if (cmd && cmd.params.has(p)) {
            if (!t.includes('=')) {
                if (cmd.params.get(p).type === BOOLEAN_TYPE) {
                    if (BOOLEAN_VALUES.has(rest[k + 1])) k++;
                } else {
                    k++;
                }
            }
            continue;
        }
        if (afterSeparator) {
            findings.push(`unknown parameter --${p} of ${name}`);
            continue;
        }
        const takes = takesOf(snapshot, node.options, `--${p}`);
        if (takes === undefined) {
            findings.push(cmd ? `unknown parameter --${p} of ${name}` : `unknown option --${p} of unity command ${name}`);
        } else {
            k += valueTokens(takes, t, rest[k + 1]);
        }
    }
    return { status: 'checked', findings };
}

/** Checks the tokens after the word `unity` against a snapshot (`readSnapshot`). */
export function checkInvocation(tokens, snapshot) {
    const findings = [];
    const { nodes, globalOptions } = snapshot.tree;
    if (tokens.length === 0) return { status: 'skipped', findings };
    // Global options may come before the command (`unity --proxy-disable releases …`): consume them with their values.
    let i = 0;
    while (i < tokens.length && tokens[i].startsWith('-')) {
        const name = optionName(tokens[i]);
        if (ROOT_FLAGS.includes(name)) {
            i++;
            continue;
        }
        const takes = globalOptions.get(name)?.takes;
        if (takes === undefined) {
            // An unknown option may take a value, so the words after it cannot be read as a command.
            findings.push(`unknown option ${name} of unity`);
            return { status: 'checked', findings };
        }
        i += 1 + valueTokens(takes, tokens[i], tokens[i + 1]);
    }
    if (i >= tokens.length) return { status: 'checked', findings };
    if (PLACEHOLDER_PATTERN.test(tokens[i])) return { status: 'skipped', findings };
    let nodePath = resolveNode(snapshot.tree, '', tokens[i]);
    if (nodePath === undefined) {
        findings.push(`unknown command unity ${tokens[i]}`);
        return { status: 'checked', findings };
    }
    i++;
    while (i < tokens.length && !tokens[i].startsWith('-')) {
        const next = resolveNode(snapshot.tree, nodePath, tokens[i]);
        if (next === undefined) break;
        nodePath = next;
        i++;
    }
    if (nodePath === PIPELINE_COMMAND_NODE) return checkPipelineCommand(tokens.slice(i), snapshot);

    const node = nodes.get(nodePath);
    for (let k = i; k < tokens.length; k++) {
        const t = tokens[k];
        if (t === OPTION_SEPARATOR) break; // the rest goes to another program
        if (!t.startsWith('--') || PLACEHOLDER_PATTERN.test(t)) continue;
        const name = optionName(t);
        const takes = takesOf(snapshot, node.options, name);
        if (takes === undefined) findings.push(`unknown option ${name} of unity ${nodePath}`);
        else k += valueTokens(takes, t, tokens[k + 1]);
    }
    return { status: 'checked', findings };
}

function collectMarkdownFiles(paths) {
    const files = [];
    const walk = dir => {
        const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name, 'en'));
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full);
            else if (entry.isFile() && entry.name.endsWith(MARKDOWN_EXTENSION)) files.push(full);
        }
    };
    for (const p of paths) {
        if (fs.statSync(p).isDirectory()) walk(p);
        else files.push(p);
    }
    return files;
}

/** Checks every `unity …` call of the given files and folders; `allow` holds exact call texts whose findings are expected. */
export function checkFiles(paths, snapshot, allow = new Set()) {
    const result = { files: 0, invocations: 0, checked: 0, skipped: 0, skippedNoCatalog: 0, allowed: 0, findings: [] };
    for (const file of collectMarkdownFiles(paths)) {
        result.files++;
        for (const invocation of extractInvocations(fs.readFileSync(file, 'utf8'))) {
            result.invocations++;
            const tokens = tokenize(invocation.text).slice(1); // drop the word `unity`
            const { status, findings } = checkInvocation(tokens, snapshot);
            if (status === 'checked') result.checked++;
            else if (status === 'skipped') result.skipped++;
            else result.skippedNoCatalog++;
            if (findings.length === 0) continue;
            if (allow.has(invocation.text)) {
                result.allowed++;
                continue;
            }
            for (const finding of findings) {
                result.findings.push({ file, line: invocation.line, text: invocation.text, finding });
            }
        }
    }
    return result;
}
