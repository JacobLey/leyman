import type { PackWith } from './root.js';
import { execFile } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import semver from 'semver';
import { findInstalled } from './installed.js';

const execFileAsync = promisify(execFile);

/**
 * The `package.json` fields the peer check reads, as published: with `workspace:` and `catalog:` versions resolved.
 */
export interface PeersPackageJson {
    version?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
}

/**
 * The workspace's exceptions to the peer ranges dependencies declare, keyed `<dependency>><peer>` as pnpm writes
 * them. npm has neither setting.
 */
interface PeerExceptions {
    /**
     * The versions `peerDependencyRules.allowedVersions` accepts beyond the declared range.
     */
    allowed: Readonly<Record<string, string>>;
    /**
     * The ranges `overrides` puts in place of the declared range, from its `<dependency>><peer>:peer` keys
     * ({@link https://pnpm.io/settings#overrides}). `-` removes the peer.
     */
    overrides: Readonly<Record<string, string>>;
}

/**
 * Reads one of pnpm's settings for the workspace the package is in.
 *
 * @param cwd - the package directory, where pnpm reads the workspace's settings from
 * @param name - the setting's key, as `pnpm-workspace.yaml` spells it
 * @returns its value, or `null` when unset
 */
const pnpmSetting = async (cwd: string, name: string): Promise<unknown> => {
    const { stdout } = await execFileAsync('pnpm', ['config', 'get', name, '--json'], { cwd });
    return JSON.parse(stdout) as unknown;
};

/**
 * The workspace's exceptions to declared peer ranges.
 *
 * @param cwd - the package directory, where pnpm reads the workspace's settings from
 * @param packWith - the package manager
 * @returns the exceptions, none unless packing with pnpm
 */
const peerExceptionsOf = async (cwd: string, packWith: PackWith): Promise<PeerExceptions> => {
    if (packWith !== 'pnpm') {
        return { allowed: {}, overrides: {} };
    }
    const [rules, overrides] = await Promise.all([
        pnpmSetting(cwd, 'peerDependencyRules') as Promise<{
            allowedVersions?: Record<string, string>;
        } | null>,
        pnpmSetting(cwd, 'overrides') as Promise<Record<string, string> | null>,
    ]);
    return {
        allowed: rules?.allowedVersions ?? {},
        overrides: Object.fromEntries(
            Object.entries(overrides ?? {}).flatMap(([key, range]) =>
                key.endsWith(':peer') ? [[key.slice(0, -':peer'.length), range]] : []
            )
        ),
    };
};

/**
 * A dependency's peer range as it is published. A workspace package's installed `package.json` is its source, whose
 * `workspace:` ranges pnpm replaces on publish
 * ({@link https://pnpm.io/workspaces#publishing-workspace-packages}): `workspace:^1.2.3` becomes `^1.2.3`, and
 * `workspace:^`, `workspace:~` and `workspace:*` become `^`, `~` or exactly the version of the peer package, as
 * installed beside the dependency.
 *
 * @param params - the range and where the dependency is installed
 * @param params.range - the range the dependency's installed `package.json` declares
 * @param params.peer - the peer's package name
 * @param params.directory - the dependency's real directory, which the peer package is resolved from
 * @returns the published range, or `null` for a bare `workspace:` range whose peer package (or its version) isn't
 * installed
 */
const publishedRange = async ({
    range,
    peer,
    directory,
}: {
    range: string;
    peer: string;
    directory: string;
}): Promise<string | null> => {
    if (!range.startsWith('workspace:')) {
        return range;
    }
    const specifier = range.slice('workspace:'.length);
    const prefix = { '^': '^', '~': '~', '*': '' }[specifier];
    if (prefix === undefined) {
        return specifier;
    }
    const path = await findInstalled(directory, `${peer}/package.json`);
    if (path === null) {
        return null;
    }
    const { version } = JSON.parse(await readFile(path, 'utf8')) as PeersPackageJson;
    return version === undefined ? null : `${prefix}${version}`;
};

/**
 * A dependency's peer range: as its installed `package.json` declares it, and as it is published (`null` when that
 * can't be resolved).
 */
interface DeclaredRange {
    range: string;
    published: string | null;
}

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
 * Checks one peer range of the package against the range a dependency declares for the same peer.
 *
 * @param params - the peer, both ranges and what the workspace allows
 * @param params.peer - the peer's package name
 * @param params.range - the package's valid range
 * @param params.name - the dependency's package name
 * @param params.declared - the dependency's range, as declared and as published
 * @param params.allowed - the range `peerDependencyRules.allowedVersions` adds for this dependency and peer, if any
 * @param params.override - the range a `:peer` override puts in place of the declared one, if any
 * @returns a note when the workspace's exceptions settle it, a problem when nothing does, or `null` when the range
 * fits
 */
const checkAgainst = ({
    peer,
    range,
    name,
    declared,
    allowed,
    override,
}: {
    peer: string;
    range: string;
    name: string;
    declared: DeclaredRange;
    allowed: string | undefined;
    override: string | undefined;
}): { kind: 'note' | 'problem'; message: string } | null => {
    const theirRange = declared.published;
    if (theirRange === null) {
        return {
            kind: 'problem',
            message: `peerDependencies: ${name} peers ${peer} at "${declared.range}", but ${peer} is not installed beside it with a version, so the range it publishes can't be resolved.`,
        };
    }
    if (semver.validRange(theirRange) === null) {
        return {
            kind: 'problem',
            message: `peerDependencies: ${name} peers ${peer} at "${declared.range}", which is not a version range, so "${range}" can't be checked against it.`,
        };
    }
    if (semver.subset(range, theirRange)) {
        return null;
    }
    const rule = `${name}>${peer}`;
    const settledBy = [
        ...(override === undefined
            ? []
            : [
                  override === '-'
                      ? `overrides removes it with "${rule}:peer": "-"`
                      : `overrides replaces it with "${rule}:peer": "${override}"`,
              ]),
        ...(allowed === undefined
            ? []
            : [`peerDependencyRules.allowedVersions allows "${rule}": "${allowed}"`]),
    ];
    // An override replaces the declared range, which the allowed versions then add to
    const domain = [override ?? theirRange, ...(allowed === undefined ? [] : [allowed])].join(
        ' || '
    );
    if (settledBy.length > 0 && (override === '-' || isWithin(range, domain))) {
        return {
            kind: 'note',
            message: `peerDependencies: ${peer} is "${range}", outside ${name}'s "${theirRange}", but ${settledBy.join(' and ')}.`,
        };
    }
    return {
        kind: 'problem',
        message: `peerDependencies: ${peer} is "${range}", which allows versions outside ${name}'s "${theirRange}". Narrow it to fit.`,
    };
};

/**
 * Checks that each peer range of the package fits inside the range every runtime dependency (`dependencies`, peers,
 * optional) that peers the same package declares. A wider range lets users install a version that one of the
 * package's dependencies doesn't support, such as a `typescript: *` beside typescript-eslint's `>=4.8.4 <6.1.0`.
 * Only the installed version of each dependency is read.
 *
 * With pnpm, the workspace's exceptions for exactly that dependency and peer count as declared, since the workspace
 * already accepts them there: a range `peerDependencyRules.allowedVersions` adds (`<dependency>><peer>`), and a
 * range an override puts in place of the declared one (`<dependency>><peer>:peer`, where `-` removes the peer). Each
 * one that settles a range is a note rather than a problem, so the exception stays visible.
 *
 * @param params - the package, its `package.json` and its package manager
 * @param params.cwd - the package directory
 * @param params.packageJson - the published `package.json`
 * @param params.packWith - the package manager, whose settings may make exceptions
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
            ].flatMap((dependencies = {}) => Object.keys(dependencies))
        ),
    ].toSorted((a, b) => Number(a > b) - Number(a < b));
    const exceptions = await peerExceptionsOf(cwd, packWith);
    const installed = await Promise.all(
        runtimeDependencies.map(async name => {
            const path = await findInstalled(cwd, `${name}/package.json`);
            if (path === null) {
                return { name, peers: null };
            }
            const json = JSON.parse(await readFile(path, 'utf8')) as PeersPackageJson;
            const directory = Path.dirname(await realpath(path));
            const theirs = await Promise.all(
                Object.entries(json.peerDependencies ?? {}).map(
                    async ([peer, range]) =>
                        [
                            peer,
                            { range, published: await publishedRange({ range, peer, directory }) },
                        ] as const
                )
            );
            return { name, peers: new Map(theirs) };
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
            const declared = theirs?.get(peer);
            const finding =
                declared &&
                checkAgainst({
                    peer,
                    range,
                    name,
                    declared,
                    allowed: exceptions.allowed[`${name}>${peer}`],
                    override: exceptions.overrides[`${name}>${peer}`],
                });
            if (finding) {
                (finding.kind === 'note' ? notes : problems).push(finding.message);
            }
        }
    }
    return { notes, problems };
};
