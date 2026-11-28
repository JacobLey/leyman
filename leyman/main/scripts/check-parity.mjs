// Checks that the values the devcontainer and CI pin separately still match (`parity.mjs` lists them), so
// `dagger-test` can't run under a different runtime or service settings than local development (see "Version parity"
// in the devcontainer skill). A value that can't be found fails too, so renaming a pin can't quietly drop it from the
// check.
//
// Has no dependencies, because CI's `test` job runs it straight from the checkout, with no `node_modules`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isInDaggerSource } from './dagger-source.mjs';
import { parityChecks } from './parity.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');

const texts = new Map();
const readText = file => {
    if (!texts.has(file)) {
        texts.set(file, readFileSync(path.join(workspaceRoot, file), 'utf8'));
    }
    return texts.get(file);
};

const failures = () =>
    parityChecks
        .map(({ name, sources }) => ({
            name,
            found: sources.map(({ file, what, read }) => ({
                where: `${what} in ${file}`,
                value: read(readText(file)),
            })),
        }))
        .filter(({ found }) => {
            const values = new Set(found.map(({ value }) => value));
            return values.size > 1 || values.has(undefined);
        })
        .map(({ name, found }) =>
            [
                `${name} differs:`,
                ...found.map(({ where, value }) => `  ${where}: ${value ?? 'not found'}`),
            ].join('\n')
        );

// The source Dagger tests leaves these directories out (`New` in `dagger/main.go`), so inside it there is nothing to
// compare. The `test` job in CI runs this script from the checkout first, where they do exist.
if (isInDaggerSource(workspaceRoot)) {
    console.log('Skipped: the devcontainer is not part of the source Dagger tests');
} else {
    const found = failures();
    if (found.length > 0) {
        console.error(found.join('\n'));
        process.exitCode = 1;
    }
}
