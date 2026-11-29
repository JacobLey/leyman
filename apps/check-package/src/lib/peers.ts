import type { PackWith } from './root.js';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import semver from 'semver';
import { findInstalled } from './installed.js';

const execFileAsync = promisify(execFile);

/**
 * The `package.json` fields the peer check reads, as published: with `workspace:` and `catalog:` versions resolved.
 */
export interface PeersPackageJson {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

/**
 * The peer versions pnpm's `peerDependencyRules.allowedVersions` accepts beyond what a dependency declares, keyed
 * `<dependency>><peer>` as pnpm writes them. npm has no such setting.
 *
 * @param cwd - the package directory, where pnpm reads the workspace's settings from
 * @param packWith - the package manager
 * @returns each allowed range, by key
 */
const allowedVersionsOf = async (
    cwd: string,
    packWith: PackWith
): Promise<Readonly<Record<string, string>>> => {
    if (packWith !== 'pnpm') {
        return {};
    }
    const { stdout } = await execFileAsync(
        'pnpm',
        ['config', 'get', 'peerDependencyRules', '--json'],
        { cwd }
    );
    const rules = JSON.parse(stdout) as { allowedVersions?: Record<string, string> } | null;
    return rules?.allowedVersions ?? {};
};

/**
 * Whether every version `range` allows is in `domain`.
 *
 * @param range - a valid range
 * @param domain - any range, which may be invalid
 * @returns `false` for an invalid `domain`
 */
const isWithin = (range: string, domain: string): boolean =>
    semver.validRange(domain) !== null && semver.subset(range, domain);

/**
 * Checks that each peer range of the package fits inside the range every runtime dependency (`dependencies`, peers,
 * optional) that peers the same package declares. A wider range lets users install a version that one of the
 * package's dependencies doesn't support, such as a `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0`.
 * Only the installed version of each dependency is read.
 *
 * With pnpm, a range `peerDependencyRules.allowedVersions` adds for exactly that dependency and peer
 * (`<dependency>><peer>`) counts as declared, since the workspace already accepts it there. Each one that settles a
 * range is a note rather than a problem, so the exception stays visible.
 *
 * @param params - the package, its `package.json` and its package manager
 * @param params.cwd - the package directory
 * @param params.packageJson - the published `package.json`
 * @param params.packWith - the package manager, whose settings may allow more versions
 * @returns each problem found, and a note for each exception that settled one
 */
export const peerProblems = async ({
    cwd,
    packageJson,
    packWith,
}: {
    cwd: string;
    packageJson: PeersPackageJson;
    packWith: PackWith;
}): Promise<{ notes: string[]; problems: string[] }> => {
    // By UTF-16 code unit, so the order doesn't depend on the locale
    const peers = Object.entries(packageJson.peerDependencies ?? {}).toSorted(
        ([a], [b]) => Number(a > b) - Number(a < b)
    );
    if (peers.length === 0) {
        return { notes: [], problems: [] };
    }
    const runtimeDependencies = [
        ...new Set(
            [
                packageJson.dependencies,
                packageJson.peerDependencies,
                packageJson.optionalDependencies,
            ].flatMap(dependencies => Object.keys(dependencies ?? {}))
        ),
    ].toSorted((a, b) => Number(a > b) - Number(a < b));
    const allowedVersions = await allowedVersionsOf(cwd, packWith);
    const installed = await Promise.all(
        runtimeDependencies.map(async name => {
            const path = await findInstalled(cwd, `${name}/package.json`);
            const json =
                path === null
                    ? null
                    : (JSON.parse(await readFile(path, 'utf8')) as PeersPackageJson);
            return { name, peers: json && (json.peerDependencies ?? {}) };
        })
    );

    const notes: string[] = [];
    const problems: string[] = [];
    for (const { name, peers: theirs } of installed) {
        if (theirs === null) {
            problems.push(
                `peerDependencies: ${name} is not installed, so its peer ranges can't be checked.`
            );
        }
    }
    for (const [peer, range] of peers) {
        if (semver.validRange(range) === null) {
            problems.push(
                `peerDependencies: ${peer} is "${range}", which is not a version range, so it can't be checked against its dependencies' ranges.`
            );
            continue;
        }
        for (const { name, peers: theirs } of installed) {
            const theirRange = theirs?.[peer];
            if (theirRange === undefined || isWithin(range, theirRange)) {
                continue;
            }
            const rule = `${name}>${peer}`;
            const allowed = allowedVersions[rule];
            if (allowed !== undefined && isWithin(range, `${theirRange} || ${allowed}`)) {
                notes.push(
                    `peerDependencies: ${peer} is "${range}", outside ${name}'s "${theirRange}", but peerDependencyRules.allowedVersions allows "${rule}": "${allowed}".`
                );
            } else {
                problems.push(
                    `peerDependencies: ${peer} is "${range}", which allows versions outside ${name}'s "${theirRange}". Narrow it to fit.`
                );
            }
        }
    }
    return { notes, problems };
};
