// What the scripts testing published packages share: the published packages, with their support floor, and how to run
// each one's own test suites.

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

/**
 * Floors older than Mocha starts on, and the oldest version of their line it does start on, which tests them instead.
 * Mocha 12 needs Node.js 20.19: https://github.com/mochajs/mocha/blob/v12.0.3/package.json
 */
const oldestTestable = new Map([['20.0.0', '20.19.0']]);

/**
 * The exact oldest version an `engines.node` range allows, or {@link oldestTestable} for it.
 * `check-package` checks every published package names its floor as `>=<version>`.
 *
 * @param name - the package, for the error
 * @param range - its `engines.node`
 * @returns the version, e.g. `22.12.0`
 * @throws {Error} when the range isn't `>=<version>`
 */
const floorOf = (name, range) => {
    const match = /^>=\s*(?<major>\d+)(?:\.(?<minor>\d+)(?:\.(?<patch>\d+))?)?$/v.exec(range);
    if (!match?.groups) {
        throw new Error(`${name}: engines.node "${range}" is not ">=<version>"`);
    }
    const { major, minor = '0', patch = '0' } = match.groups;
    const floor = `${major}.${minor}.${patch}`;
    return oldestTestable.get(floor) ?? floor;
};

/**
 * Every published package, sorted by name. Found the same way `Publish` in `dagger/main.go` finds what to publish.
 * A package's `floor` is the exact oldest Node.js its `engines.node` allows (`>=24` is 24.0.0, `>=22.12` is 22.12.0),
 * or `null` without one (only config files, so nothing to run).
 *
 * @returns each package's name, directory (`path`), `floor` and `package.json` (`json`)
 */
export const publishedPackages = () => {
    // eslint-disable-next-line sonarjs/no-os-command-from-path -- pnpm comes from PATH, as it does for every Nx target
    const workspace = execFileSync('pnpm', ['ls', '--recursive', '--depth', '-1', '--json'], {
        encoding: 'utf8',
    });
    return JSON.parse(workspace)
        .filter(pkg => !pkg.private && pkg.name !== undefined)
        .map(pkg => {
            const json = readJson(path.join(pkg.path, 'package.json'));
            const range = json.engines?.node;
            return {
                name: pkg.name,
                path: pkg.path,
                floor: range === undefined ? null : floorOf(pkg.name, range),
                json,
            };
        })
        .toSorted((a, b) => a.name.localeCompare(b.name));
};

/**
 * Mocha's timeout, as the targets in `nx.json` take it: `MOCHA_TIMEOUT` where it is set.
 *
 * @param milliseconds - the timeout otherwise
 * @returns the argument
 */
export const mochaTimeout = milliseconds => process.env.MOCHA_TIMEOUT || String(milliseconds);
const unitTimeout = 2000;
export const integrationTimeout = 10_000;

// Each target's command, as in `nx.json`, without `c8`
const suites = {
    'mocha-unit-test': [
        'node_modules/mocha/bin/mocha.js',
        '--timeout',
        mochaTimeout(unitTimeout),
        '--recursive',
        'dist-test/unit/**/*.spec.*js',
    ],
    'mocha-integration-test': [
        'node_modules/mocha/bin/mocha.js',
        '--timeout',
        mochaTimeout(integrationTimeout),
        '--recursive',
        'dist-test/integration/**/*.spec.*js',
    ],
    'vitest-unit-test': [
        'node_modules/vitest/vitest.mjs',
        'run',
        '--config',
        'node_modules/@leyman/configs/vitest.config.js',
        '--root',
        '.',
    ],
};

/**
 * The test suites a package has: each of its `mocha-unit-test`, `mocha-integration-test` and `vitest-unit-test`
 * targets that runs the command in `nx.json`. One that overrides the command is skipped, with a message, since it runs
 * something other than a suite.
 *
 * @param pkg - a package from {@link publishedPackages}
 * @returns each suite's target and the arguments to run it with, from the package's directory
 */
export const packageSuites = pkg => {
    const { targets = {} } = readJson(path.join(pkg.path, 'project.json'));
    return Object.entries(suites).filter(([target]) => {
        if (!Object.hasOwn(targets, target)) {
            return false;
        }
        // `@leyman/eslint-config` lints itself as its integration test
        if (targets[target].options?.commands ?? targets[target].options?.command) {
            console.log(`Skipping ${pkg.name}:${target}: it overrides the command in nx.json`);
            return false;
        }
        return true;
    });
};

/**
 * How a package's suite is spawned: from its directory, with source maps, printing its output.
 *
 * @param pkg - a package from {@link publishedPackages}
 * @returns the options for `spawn` or `spawnSync`
 */
export const suiteOptions = pkg => ({
    cwd: pkg.path,
    env: { ...process.env, NODE_OPTIONS: '--enable-source-maps' },
    stdio: 'inherit',
});

/**
 * Runs one suite of a package, from its compiled `dist-test`, printing its output.
 *
 * @param binary - the Node.js binary to run it with
 * @param pkg - a package from {@link publishedPackages}
 * @param args - the suite's arguments, from {@link packageSuites}
 * @returns whether it passed
 */
export const didSuitePass = (binary, pkg, args) => {
    const { status } = spawnSync(binary, args, suiteOptions(pkg));
    return status === 0;
};
