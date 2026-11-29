import { readFile } from 'node:fs/promises';
import semver from 'semver';
import { findInstalled } from './installed.js';

/**
 * The `package.json` fields the peer check reads, as published: with `workspace:` and `catalog:` versions resolved.
 */
export interface PeersPackageJson {
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

/**
 * Checks that each peer range of the package fits inside the range every runtime dependency (`dependencies`, peers,
 * optional) that peers the same package declares. A wider range lets users install a version that one of the
 * package's dependencies doesn't support, such as a `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0`.
 * Only the installed version of each dependency is read.
 *
 * @param cwd - the package directory
 * @param packageJson - the published `package.json`
 * @returns each problem found
 */
export const peerProblems = async (
    cwd: string,
    packageJson: PeersPackageJson
): Promise<string[]> => {
    // By UTF-16 code unit, so the order doesn't depend on the locale
    const peers = Object.entries(packageJson.peerDependencies ?? {}).toSorted(
        ([a], [b]) => Number(a > b) - Number(a < b)
    );
    if (peers.length === 0) {
        return [];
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
            if (
                theirRange !== undefined &&
                (semver.validRange(theirRange) === null || !semver.subset(range, theirRange))
            ) {
                problems.push(
                    `peerDependencies: ${peer} is "${range}", which allows versions outside ${name}'s "${theirRange}". Narrow it to fit.`
                );
            }
        }
    }
    return problems;
};
