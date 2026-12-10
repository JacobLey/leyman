// Runs the test suites of each published package with the lowest version of each third-party dependency and peer its
// ranges allow, so a range never promises a version the package doesn't work with. The lockfile installs the newest
// version each range takes, which is all the other targets test.
//
// Each range's lowest version is the lowest published one in each of its alternatives (`^18 || ^19` has two), and one
// the lockfile already installs for that package is skipped. Round N installs every package's Nth alternative at
// once, with scoped overrides (`"<package>>react": "18.0.0"`), reinstalling without the frozen lockfile, then runs the
// suites of the packages it changed. It fails at the end naming each suite that failed, with the versions it ran on.
//
// It rewrites `pnpm-workspace.yaml` and `pnpm-lock.yaml`, then restores both and reinstalls, even when it fails or is
// stopped by SIGINT or SIGTERM: the signal is passed on to the install or suite running, no further step starts, and
// once restored it exits with 128 plus the signal's number (130 or 143).

import { execFileSync, spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';
import path from 'node:path';
import semver from 'semver';
import { parse, parseDocument } from 'yaml';
import { packageSuites, publishedPackages, suiteOptions } from './packages.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');
const workspaceFile = path.join(workspaceRoot, 'pnpm-workspace.yaml');
const lockfile = path.join(workspaceRoot, 'pnpm-lock.yaml');

// What a package installs at runtime, so what its ranges promise
const rangeFields = ['dependencies', 'optionalDependencies', 'peerDependencies'];

// Packages released in lockstep with another, installed at its version wherever the package installs them, since a
// mismatched pair fails for reasons that have nothing to do with the range under test
const companions = {
    // The react-dom release requires the exact same version of react
    react: ['react-dom'],
};

const workspaceText = readFileSync(workspaceFile, 'utf8');
const lockfileText = readFileSync(lockfile, 'utf8');
const { catalog = {}, catalogs = {} } = parse(workspaceText);
const { importers } = parse(lockfileText);

/**
 * The entries of a catalog: the default one for `catalog:` (or `catalog:default`), else the one it names.
 *
 * @param catalogName - what follows `catalog:`
 * @returns its entries, or `undefined` if there is no such catalog
 */
const catalogEntries = catalogName =>
    catalogName === '' || catalogName === 'default'
        ? (catalogs.default ?? catalog)
        : catalogs[catalogName];

/**
 * The range a dependency's specifier stands for, with `catalog:` resolved from `pnpm-workspace.yaml`.
 *
 * @param pkg - the package depending on it, for the error
 * @param name - the dependency
 * @param specifier - as the package's `package.json` has it
 * @returns the semver range it allows
 * @throws {Error} when the specifier isn't a range or a catalog entry
 */
const rangeOf = (pkg, name, specifier) => {
    const catalogName = /^catalog:(?<name>.*)$/v.exec(specifier)?.groups?.name;
    const range = catalogName === undefined ? specifier : catalogEntries(catalogName)?.[name];
    if (range === undefined || semver.validRange(range) === null) {
        throw new Error(`${pkg.name}: ${name} is "${specifier}", which isn't a version range`);
    }
    return range;
};

/**
 * The version the lockfile installs for a package.
 *
 * @param pkg - the package
 * @param name - one of its dependencies, peers or devDependencies
 * @returns the version, or `undefined` if it installs none
 */
const lockedVersion = (pkg, name) => {
    const importer = importers[path.relative(workspaceRoot, pkg.path)] ?? {};
    const locked = ['dependencies', 'optionalDependencies', 'devDependencies']
        .map(field => importer[field]?.[name]?.version)
        .find(version => version !== undefined);
    // Peers it resolved follow in parentheses: `5.0.5(@types/node@26.0.0)`
    return locked?.split('(', 1)[0];
};

const publishedVersions = new Map();
/**
 * The lowest published version in a range.
 *
 * @param name - the package
 * @param range - one alternative of a range
 * @returns the version
 * @throws {Error} when none is published
 */
const lowestPublished = (name, range) => {
    if (!publishedVersions.has(name)) {
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm comes from PATH, as it does for every Nx target
        const output = execFileSync('pnpm', ['view', name, 'versions', '--json'], {
            cwd: workspaceRoot,
            encoding: 'utf8',
        });
        publishedVersions.set(name, [JSON.parse(output)].flat());
    }
    const lowest = semver.minSatisfying(publishedVersions.get(name), range);
    if (lowest === null) {
        throw new Error(`No published version of ${name} is in "${range}"`);
    }
    return lowest;
};

/**
 * The lowest version of each alternative of a dependency's range that the lockfile doesn't already install.
 *
 * @param pkg - the package depending on it
 * @param name - the dependency
 * @param specifier - as the package's `package.json` has it
 * @returns each alternative's index (its round) and version
 */
const lowestVersions = (pkg, name, specifier) => {
    const installed = lockedVersion(pkg, name);
    return rangeOf(pkg, name, specifier)
        .split('||')
        .map((alternative, round) => ({
            round,
            // Asks the registry only when the lockfile can't already have it
            version:
                semver.minVersion(alternative)?.version === installed
                    ? installed
                    : lowestPublished(name, alternative),
        }))
        .filter(({ version }) => version !== installed);
};

const packages = publishedPackages();
// Installed from this workspace, as their current build, so never at a published version. A published package depends
// on no private one
const workspaceNames = new Set(packages.map(pkg => pkg.name));

// Round N: each package's dependencies to install at the lowest version of their Nth alternative
const rounds = [];
for (const pkg of packages) {
    const dependencies = rangeFields.flatMap(field => Object.entries(pkg.json[field] ?? {}));
    for (const [name, specifier] of dependencies) {
        if (specifier.startsWith('workspace:') || workspaceNames.has(name)) {
            continue;
        }
        for (const { round, version } of lowestVersions(pkg, name, specifier)) {
            rounds[round] ??= new Map();
            rounds[round].set(pkg, [...(rounds[round].get(pkg) ?? []), { name, version }]);
        }
    }
}

/**
 * The scoped overrides that install a round's versions, each companion following the package it is released with.
 *
 * @param round - each package's dependencies and their versions
 * @returns `pnpm-workspace.yaml`'s overrides
 */
const overridesOf = round => {
    const overrides = {};
    for (const [pkg, dependencies] of round) {
        for (const { name, version } of dependencies) {
            overrides[`${pkg.name}>${name}`] = version;
            const installedCompanions = (companions[name] ?? []).filter(
                companion => lockedVersion(pkg, companion) !== undefined
            );
            for (const companion of installedCompanions) {
                overrides[`${pkg.name}>${companion}`] = version;
            }
        }
    }
    return overrides;
};

// The signal that stopped the run, once one has (Node.js doesn't exit on it until the workspace is restored), and the
// install or suite running, which a signal is passed on to
const run = { stoppedBy: null, child: null };
const stop = signal => {
    run.stoppedBy ??= signal;
    run.child?.kill(signal);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

/**
 * Runs a command, printing its output, unless a signal already stopped the run.
 *
 * @param command - the executable
 * @param args - its arguments
 * @param options - `spawn`'s options
 * @returns whether it exited with 0
 */
const didRun = async (command, args, options) => {
    if (run.stoppedBy !== null) {
        return false;
    }
    const child = spawn(command, args, options);
    run.child = child;
    const code = await new Promise(resolve => {
        const settle = exitCode => {
            run.child = null;
            resolve(exitCode);
        };
        child.on('error', () => settle(null));
        child.on('close', settle);
    });
    return code === 0;
};

/**
 * Installs with the overrides, without the frozen lockfile.
 *
 * @param overrides - `pnpm-workspace.yaml`'s overrides to add
 * @returns whether it installed
 */
const didInstall = async overrides => {
    const workspace = parseDocument(workspaceText);
    for (const [key, version] of Object.entries(overrides)) {
        workspace.setIn(['overrides', key], version);
    }
    // An override of a peer (`"<package>>eslint": "10.4.0"`) also becomes the range it asks of every dependent, which
    // install their own, newer version: an unmet peer by design, which a strict install would fail on
    workspace.set('strictPeerDependencies', false);
    writeFileSync(workspaceFile, workspace.toString());
    // The pnpm on PATH, as for every Nx target
    return didRun('pnpm', ['install', '--no-frozen-lockfile'], {
        cwd: workspaceRoot,
        stdio: 'inherit',
    });
};

/**
 * Runs the suites of each package a round changed.
 *
 * @param round - each package's dependencies and their versions
 * @returns each suite that failed, with the versions it ran on
 */
const runRound = async round => {
    const failed = [];
    for (const [pkg, dependencies] of round) {
        const versions = dependencies.map(({ name, version }) => `${name}@${version}`).join(', ');
        const toRun = packageSuites(pkg);
        if (toRun.length === 0) {
            console.log(`${pkg.name} has no suites to run with ${versions}`);
        }
        for (const [target, args] of toRun) {
            console.log(`Running ${pkg.name}:${target} with ${versions}`);
            if (!(await didRun(process.execPath, args, suiteOptions(pkg)))) {
                failed.push(`${pkg.name}:${target} with ${versions}`);
            }
        }
    }
    return failed;
};

const failed = [];
try {
    // A round no package has an alternative for is empty
    const toInstall = rounds.entries().filter(([, round]) => round !== undefined);
    for (const [index, round] of toInstall) {
        if (run.stoppedBy !== null) {
            break;
        }
        const overrides = overridesOf(round);
        console.log(`Round ${index + 1} of ${rounds.length}, installing:`);
        for (const [key, version] of Object.entries(overrides)) {
            console.log(`  ${key}@${version}`);
        }
        if (await didInstall(overrides)) {
            failed.push(...(await runRound(round)));
        } else {
            failed.push(`Round ${index + 1}: installing ${Object.keys(overrides).join(', ')}`);
        }
    }
} finally {
    writeFileSync(workspaceFile, workspaceText);
    writeFileSync(lockfile, lockfileText);
    if (rounds.length > 0) {
        console.log('Restoring the installed dependencies');
        // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm comes from PATH, as it does for every Nx target
        execFileSync('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], {
            cwd: workspaceRoot,
            stdio: 'inherit',
        });
    }
}

if (run.stoppedBy !== null) {
    // A shell reports a process a signal stopped as 128 plus the signal's number
    const signalExitBase = 128;
    console.error(`Stopped by ${run.stoppedBy}, with the workspace restored`);
    process.exitCode = signalExitBase + constants.signals[run.stoppedBy];
} else if (failed.length > 0) {
    console.error('Failed:');
    for (const name of failed) {
        console.error(`  ${name}`);
    }
    process.exitCode = 1;
}
