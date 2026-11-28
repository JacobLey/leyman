// The workspace's packages, as pnpm finds them from the `packages` globs of pnpm-workspace.yaml, but only among the
// files Git would see (`visible-files.mjs`), so a `package.json` left under an ignored directory never counts.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { visibleFiles } from './visible-files.mjs';

/**
 * Every package of the workspace. A glob names package directories, as pnpm reads it, and a glob starting with `!`
 * leaves out what any other glob matched, wherever it is in the list (https://pnpm.io/pnpm-workspace-yaml). pnpm also
 * never looks in `node_modules`.
 *
 * @param root - the directory holding pnpm-workspace.yaml
 * @param files - the files Git would see, relative to the root, when the caller has them already
 * @returns each package's directory, relative to the root with `/` separators, and its `package.json`, sorted by
 * directory
 */
export const workspacePackages = (root, files = visibleFiles(root).files) => {
    const { packages = [] } =
        parse(readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8')) ?? {};
    const included = packages.filter(pattern => !pattern.startsWith('!'));
    const excluded = packages
        .filter(pattern => pattern.startsWith('!'))
        .map(pattern => pattern.slice(1));
    const matches = (file, patterns) =>
        patterns.some(pattern =>
            path.posix.matchesGlob(file, path.posix.join(pattern, 'package.json'))
        );
    return files
        .filter(
            file =>
                path.posix.basename(file) === 'package.json' &&
                !file.split('/').includes('node_modules') &&
                matches(file, included) &&
                !matches(file, excluded)
        )
        .map(file => ({
            directory: path.posix.dirname(file),
            json: JSON.parse(readFileSync(path.join(root, file), 'utf8')),
        }));
};
