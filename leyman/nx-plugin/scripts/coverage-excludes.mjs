// Prints what `leyman-coverage-report` excludes from a project's coverage, a pattern per line, from the project's
// directory: coverage-excludes.mjs <c8rc>.
//
// c8's `--all` counts a source no test loaded as uncovered, so two kinds of file would never reach 100%:
//
// - Those of a project nested in this one (a directory with its own project.json), which has its own coverage.
// - Those that only declare types. No line of them can run, and with nothing to import at runtime, nothing loads them.
//
// c8 replaces the config's `exclude` with any given on the command line, so when there is a pattern of either kind the
// config's are printed too.

import { existsSync, globSync, readFileSync } from 'node:fs';
import path from 'node:path';

const [configFile] = process.argv.slice(2);

const nested = globSync('*/**/project.json', {
    exclude: dir => path.basename(dir) === 'node_modules',
}).map(file => `${path.dirname(file)}/**`);

// Either kind, whichever starts first. A comment matches in one way only: a pattern that could end one at several places
// would take exponential time
const comment = /\/\/[^\n]*|\/\*(?:[^*]|\*(?!\/))*\*\//gv;

/**
 * Whether a compiled module only declared types: a compiler leaves its comments, and the `export {}` that keeps it a
 * module.
 *
 * @param code - compiled module
 * @returns true if none of it can run
 */
const isTypesOnly = code => /^(?:export\s*\{\s*\};?)?$/v.test(code.replaceAll(comment, '').trim());

const typeFiles = globSync('dist/**/*.{js,mjs}')
    .filter(file => existsSync(`${file}.map`) && isTypesOnly(readFileSync(file, 'utf8')))
    .flatMap(file => {
        const { sources } = JSON.parse(readFileSync(`${file}.map`, 'utf8'));
        return sources.map(source => path.join(path.dirname(file), source));
    });

const patterns = [...nested, ...typeFiles];
if (patterns.length > 0) {
    patterns.push(...(JSON.parse(readFileSync(configFile, 'utf8')).exclude ?? []));
}
process.stdout.write(patterns.map(pattern => `${pattern}\n`).join(''));
