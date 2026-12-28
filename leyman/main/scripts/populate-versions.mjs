// Writes each version that is pinned in several files from its one source, so a bump is one edit, then this script
// (the `populate-versions` target, which `verify` runs). The Dagger version comes from `engineVersion` in
// `dagger/dagger-module.toml`, the file the Dagger CLI itself reads.
//
//   node populate-versions.mjs
//
// Each copy is the rest of the one line that starts with a prefix naming its variable (`ARG DAGGER_VERSION=`),
// rewritten in place: the rest of the file stays hand-written. That is why this doesn't sign the files with
// populate-files, which owns a whole file, and also because CI's `test` job runs this straight from the checkout, with
// no `node_modules`. A source without a version, or a copy that can't be found exactly once, fails, so renaming a pin
// can't quietly drop it. A workflow not listed here that has the line gets it written too. With `CI` set (to anything but `false` or `0`) it writes nothing, and fails on each copy that
// differs, naming its file and line.
//
// A version with no one source, such as an image both the devcontainer and the Dagger module pin, is compared by
// `check-parity.mjs` instead. Has no dependencies.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isCi, isInDaggerSource } from './dagger-source.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');

const readText = file => readFileSync(path.join(workspaceRoot, file), 'utf8');

// Where each copy is, and the prefix of its line given the version's variable
const dockerfile = { file: '.devcontainer/Dockerfile', prefix: variable => `ARG ${variable}=` };
const workflow = name => ({
    file: `.github/workflows/${name}`,
    prefix: variable => `  ${variable}: `,
});

const versions = [
    {
        name: 'Dagger',
        source: 'dagger/dagger-module.toml',
        // `v1.0.0` in `dagger-module.toml`, `1.0.0` everywhere else
        read: text =>
            /^engineVersion = "v(?<version>\d+\.\d+\.\d+)"$/mv.exec(text)?.groups?.version,
        variable: 'DAGGER_VERSION',
        copies: [
            // The `ARG` in the Dockerfile, and the `env` entry in each workflow
            dockerfile,
            // fork-manifest:when ci
            workflow('ci.yml'),
            workflow('test-uncached.yml'),
            // fork-manifest:end
            // fork-manifest:repo-only
            workflow('adoption-audits.yml'),
            workflow('dagger-generated.yml'),
            workflow('comparison-report.yml'),
            // fork-manifest:end
        ],
    },
];

/**
 * The workflows a version doesn't list that pin it anyway.
 *
 * @param version - an entry of `versions`
 * @param version.variable - its variable
 * @param version.copies - the copies it lists
 * @returns each as a copy
 */
const unlistedWorkflows = ({ variable, copies }) => {
    const listed = new Set(copies.map(({ file }) => file));
    const directory = path.join(workspaceRoot, '.github/workflows');
    return (
        existsSync(directory) ? readdirSync(directory).toSorted((a, b) => a.localeCompare(b)) : []
    )
        .filter(name => /\.ya?ml$/v.test(name))
        .map(name => workflow(name))
        .filter(
            ({ file, prefix }) =>
                !listed.has(file) && readText(file).includes(`\n${prefix(variable)}`)
        );
};

/**
 * Rewrites every copy of every version in memory.
 *
 * @returns the new content of each file, each copy that differed (with its 1-based line), and each source without a
 * version or copy not found exactly once
 */
const populate = () => {
    const texts = new Map();
    const stale = [];
    const problems = [];
    for (const { name, source, read, variable, copies } of versions) {
        const value = read(readText(source));
        if (value === undefined) {
            problems.push(`${source}: no ${name} version found`);
            continue;
        }
        for (const { file, prefix } of [...copies, ...unlistedWorkflows({ variable, copies })]) {
            const text =
                texts.get(file) ??
                (existsSync(path.join(workspaceRoot, file)) ? readText(file) : undefined);
            const pattern = new RegExp(`^${RegExp.escape(prefix(variable))}(?<value>.*)$`, 'dgmv');
            const matches = text?.matchAll(pattern).toArray() ?? [];
            if (matches.length !== 1) {
                problems.push(
                    text === undefined
                        ? `${file}: doesn't exist`
                        : `${file}: expected one line starting \`${prefix(variable)}\`, found ${matches.length}`
                );
                continue;
            }
            const [match] = matches;
            const [start, end] = match.indices.groups.value;
            texts.set(file, text.slice(0, start) + value + text.slice(end));
            if (match.groups.value !== value) {
                stale.push({
                    location: `${file}:${text.slice(0, start).split('\n').length}`,
                    found: match.groups.value,
                    variable,
                    value,
                    source,
                });
            }
        }
    }
    return { texts, stale, problems };
};

// The source Dagger tests leaves out `.devcontainer` and `.github` (`New` in `dagger/main.go`), so inside it there is
// nothing to write. The `test` job in CI runs this script from the checkout first, where they do exist.
if (isInDaggerSource(workspaceRoot)) {
    console.log('Skipped: the devcontainer is not part of the source Dagger tests');
} else {
    const { texts, stale, problems } = populate();
    if (problems.length > 0) {
        console.error(problems.join('\n'));
        process.exitCode = 1;
    } else if (!isCi) {
        const changed = new Set(stale.map(({ location }) => location.split(':', 1)[0]));
        for (const file of changed) {
            writeFileSync(path.join(workspaceRoot, file), texts.get(file));
        }
        for (const { location, variable, value } of stale) {
            console.log(`Wrote ${variable} ${value} to ${location}`);
        }
    } else if (stale.length > 0) {
        console.error(
            [
                ...stale.map(
                    ({ location, found, variable, value, source }) =>
                        `${location}: ${variable} is ${found}, but ${source} has ${value}`
                ),
                'Run `nx run @leyman/main:populate-versions` to write them.',
            ].join('\n')
        );
        process.exitCode = 1;
    }
}
