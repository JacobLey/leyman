// The files of the workspace that Git would see, decided by the `.gitignore` files rather than by Git, so a check
// gets the same answer with or without a repository (in Dagger, say), and leftovers under an ignored directory never
// change it.
//
// Run as a script, it prints a hash of the list, for a target whose result depends on which files there are:
//   node leyman/main/scripts/visible-files.mjs

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ignore from 'ignore';

/**
 * Whether a path is ignored, given that its parent directory isn't. Every `.gitignore` above it gets a say, and the
 * deepest with a matching rule decides, so a nested `.gitignore` can re-include what a parent ignored.
 *
 * @param rules - each `.gitignore` from the root down to the path's directory, shallowest first
 * @param relativePath - from the root, with `/` separators
 * @param isDirectory - directory patterns (`dist/`) only match directories
 * @returns true if it is ignored
 */
const isIgnoredBy = (rules, relativePath, isDirectory) => {
    let isPathIgnored = false;
    for (const { directory, matcher } of rules) {
        const relative = directory === '' ? relativePath : relativePath.slice(directory.length + 1);
        const result = matcher.test(isDirectory ? `${relative}/` : relative);
        if (result.ignored) {
            isPathIgnored = true;
        } else if (result.unignored) {
            isPathIgnored = false;
        }
    }
    return isPathIgnored;
};

/**
 * Walks the workspace the way Git decides which files it would add: down from the root, reading each directory's
 * `.gitignore` (with negations), never entering an ignored directory or `.git`. Symbolic links are left out. It reads
 * neither `.git/info/exclude` nor a global excludes file, which hold one user's rules.
 *
 * @param root - the workspace root
 * @returns the files, relative to the root with `/` separators, and whether Git ignores a path that may not exist
 */
export const visibleFiles = root => {
    const files = [];
    const rulesByDirectory = new Map();
    const walk = (directory, parentRules) => {
        const entries = readdirSync(path.join(root, directory), { withFileTypes: true });
        const hasIgnoreFile = entries.some(entry => entry.name === '.gitignore' && entry.isFile());
        const matcher =
            hasIgnoreFile &&
            ignore().add(readFileSync(path.join(root, directory, '.gitignore'), 'utf8'));
        const rules = matcher ? [...parentRules, { directory, matcher }] : parentRules;
        rulesByDirectory.set(directory, rules);
        for (const entry of entries) {
            const entryPath = directory === '' ? entry.name : `${directory}/${entry.name}`;
            if (entry.name !== '.git' && !isIgnoredBy(rules, entryPath, entry.isDirectory())) {
                if (entry.isDirectory()) {
                    walk(entryPath, rules);
                } else if (entry.isFile()) {
                    files.push(entryPath);
                }
            }
        }
    };
    walk('', []);

    /**
     * Whether Git ignores a path: it, or a directory above it, matches an ignore rule.
     *
     * @param relativePath - from the root, with `/` separators
     * @param isDirectory - whether the path is a directory
     * @returns true if Git ignores it
     */
    const isIgnored = (relativePath, isDirectory) => {
        const parts = relativePath.split('/');
        // A directory that isn't on disk has no `.gitignore`, so it takes the rules above it
        let rules = [];
        for (const [i] of parts.entries()) {
            rules = rulesByDirectory.get(parts.slice(0, i).join('/')) ?? rules;
            const isLast = i === parts.length - 1;
            if (isIgnoredBy(rules, parts.slice(0, i + 1).join('/'), isLast ? isDirectory : true)) {
                return true;
            }
        }
        return false;
    };

    return { files: files.toSorted((a, b) => Number(a > b) - Number(a < b)), isIgnored };
};

if (import.meta.main) {
    const { files } = visibleFiles(path.resolve(import.meta.dirname, '../../..'));
    console.log(createHash('sha256').update(files.join('\0')).digest('hex'));
}
