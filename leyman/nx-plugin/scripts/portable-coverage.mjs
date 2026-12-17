#!/usr/bin/env node

// V8 coverage records absolute paths: each script's `file://` URL, and the keys and contents of its
// `source-map-cache`. Nx's task hash doesn't include the workspace's path, so a cached test result
// built at another path (a CI container, another checkout) is restored as is, and `c8 report` can't
// match its paths to the files here.
//
// So the test targets `store` their coverage with the workspace root replaced by a fixed placeholder,
// making the cached files the same wherever they were built, and `leyman-coverage-report` `restores`
// the current root into its copy just before reporting.
//
// A plain text replacement, since V8 writes paths without escaping them. The root is matched with its
// trailing slash, so `/a/b` never rewrites a path in `/a/bc`. Only the `*.json` files directly in the
// directory are rewritten: c8 reads no others.
//
// `store` also deletes each file c8 could report nothing from, as a test that starts a thread or a
// process per case over a dependency's code writes thousands of them, and a cached result of over
// 100 MB is one the hosted cache refuses. c8 drops a `node:` builtin, and a script in `node_modules`
// (its `excludeNodeModules` default) unless a source map leads out of it, which only one in the
// `source-map-cache` can, as the test targets run with `--enable-source-maps`:
// https://github.com/bcoe/c8/blob/ae5a0cf4349b92cac910cf7275e724ab7a725b9d/lib/report.js#L479-L501
// Every other script is kept, so a file is only deleted when c8 would skip all of it.

import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const usage = `Usage: leyman-portable-coverage <store|restore> <dir>

store:   replaces $NX_WORKSPACE_ROOT in the V8 coverage files in <dir> with a fixed placeholder,
         so they don't depend on where the workspace is, and deletes those that cover nothing
         c8 reports: only Node.js builtins and node_modules scripts without a source map.
restore: replaces the placeholder with the current $NX_WORKSPACE_ROOT.`;

const fail = message => {
    process.stderr.write(`leyman-portable-coverage: ${message}\n\n${usage}\n`);
    process.exitCode = 2;
    // eslint-disable-next-line n/no-process-exit -- Stop before rewriting anything
    process.exit();
};

const args = process.argv.slice(2);
if (args.some(arg => arg === '-h' || arg === '--help')) {
    process.stdout.write(`${usage}\n`);
    // eslint-disable-next-line n/no-process-exit -- Stop before rewriting anything
    process.exit();
}
const [mode, dir] = args;
if (mode !== 'store' && mode !== 'restore') {
    fail(`the first argument must be "store" or "restore", not "${mode ?? ''}"`);
}
if (args.length !== 2) {
    fail('expects exactly a mode and a directory');
}

const workspaceRoot = process.env.NX_WORKSPACE_ROOT;
const localRoot = workspaceRoot ? path.join(path.resolve(workspaceRoot), '/') : '';
// `/` would match the start of every path, and the `//` of every `file://` URL
if (localRoot === '/' || !workspaceRoot || !path.isAbsolute(workspaceRoot)) {
    fail(`NX_WORKSPACE_ROOT must be an absolute path other than /, not "${workspaceRoot ?? ''}"`);
}
// Not a path any workspace would be at, so restoring can't touch a real one
const placeholderRoot = '/__leyman_workspace_root__/';

const [from, to] = mode === 'store' ? [localRoot, placeholderRoot] : [placeholderRoot, localRoot];

/**
 * Whether c8 could report any of a V8 coverage file's scripts (see the top of this file).
 *
 * @param content - the file
 * @returns false only when every script is a builtin, or in `node_modules` without a source map
 */
const isReportable = content => {
    const { result, 'source-map-cache': sourceMaps = {} } = JSON.parse(content);
    return result.some(({ url }) => {
        if (url.startsWith('node:')) {
            return false;
        }
        const isDependency = url.startsWith('file://') && url.includes('/node_modules/');
        return !isDependency || Object.hasOwn(sourceMaps, url);
    });
};

const entries = readdirSync(dir, { withFileTypes: true }).filter(
    entry => entry.isFile() && entry.name.endsWith('.json')
);
for (const entry of entries) {
    const file = path.join(dir, entry.name);
    const content = readFileSync(file, 'utf8');
    if (mode === 'store' && !isReportable(content)) {
        rmSync(file);
        continue;
    }
    // Split and join: `replaceAll` would read `$` in the replacement as a pattern
    const rewritten = content.split(from).join(to);
    if (rewritten !== content) {
        writeFileSync(file, rewritten);
    }
}
