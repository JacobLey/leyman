import type { Semver } from './semver.js';
import { compareSemver, parseVersion } from './semver.js';

/**
 * What npm's registry holds for a package, as much of its full packument as the versions check reads. A package whose
 * every version was unpublished has none of it.
 */
export interface Packument {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- npm's registry names it
    readonly 'dist-tags'?: { readonly latest?: string };
    /**
     * Each version still published, by version. Only the keys are read.
     */
    readonly versions?: Readonly<Record<string, unknown>>;
    /**
     * When each version was published, as an ISO 8601 date, by version. It keeps the versions since unpublished.
     */
    readonly time?: Readonly<Record<string, string>>;
}

/**
 * The `minimumReleaseAge` pnpm applies when `pnpm-workspace.yaml` doesn't set it (or sets it to `null`), in minutes.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/config/src/settings.rs#L1499-L1509
 */
export const defaultMinimumReleaseAge = 1440;

/**
 * The release age settings of pnpm, as `pnpm-workspace.yaml` sets them.
 */
export interface ReleaseAge {
    /**
     * `minimumReleaseAge`: how old a version must be for pnpm to install it, in minutes. 0 holds nothing back.
     */
    readonly minutes: number;
    /**
     * Whether `minutes` is pnpm's default, as the file doesn't set it.
     */
    readonly isDefault: boolean;
    /**
     * `minimumReleaseAgeExclude`: the packages and versions installable whatever their age.
     */
    readonly exclude: readonly string[];
}

const wholeNumber = /^\+?\d+$/v;

const isMinutes = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && !Object.is(value, -0);

/**
 * Reads pnpm's release age settings as pnpm reads them: `minimumReleaseAge` is a whole number of minutes, which a
 * string of digits also spells, and `minimumReleaseAgeExclude` a list. pnpm refuses to run with any other value, and
 * reads `null` as unset.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/config/src/workspace_yaml/settings.rs#L689-L694
 *
 * @param settings - `pnpm-workspace.yaml`
 * @returns the settings, or why pnpm rejects them
 */
export const readReleaseAge = (
    settings: Readonly<Record<string, unknown>>
): ReleaseAge | { readonly invalid: string } => {
    const { minimumReleaseAge, minimumReleaseAgeExclude } = settings;
    const minutes =
        typeof minimumReleaseAge === 'string' && wholeNumber.test(minimumReleaseAge)
            ? Number(minimumReleaseAge)
            : (minimumReleaseAge ?? undefined);
    if (minutes !== undefined && !isMinutes(minutes)) {
        return {
            invalid: `minimumReleaseAge is ${Object.is(minutes, -0) ? '-0' : JSON.stringify(minimumReleaseAge)}, which pnpm rejects: it takes a whole number of minutes`,
        };
    }
    const exclude = minimumReleaseAgeExclude ?? [];
    if (!Array.isArray(exclude) || exclude.some(entry => typeof entry !== 'string')) {
        return {
            invalid: `minimumReleaseAgeExclude is ${JSON.stringify(minimumReleaseAgeExclude)}, which pnpm rejects: it takes a list of package names`,
        };
    }
    return {
        minutes: minutes ?? defaultMinimumReleaseAge,
        isDefault: minutes === undefined,
        exclude,
    };
};

/**
 * Why pnpm installs a version: `latest` when nothing is held back, `aged` when it is old enough, `exempt` when only
 * `minimumReleaseAgeExclude` lets it in, and `undated` when the packument has no publish times to hold anything back
 * by.
 */
export type InstallableReason = 'aged' | 'exempt' | 'latest' | 'undated';

/**
 * A version pnpm installs, and why.
 */
export interface Installable {
    readonly version: string;
    readonly reason: InstallableReason;
}

/**
 * How well a version stands in for a `latest` too new to install, as pnpm ranks them: best the same major and
 * prerelease-ness, then a prerelease of that major, then a lower major.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/resolving-npm-resolver/src/pick_package_from_meta/release_age.rs#L255-L288
 *
 * @param latest - the `latest` version
 * @param candidate - a version no newer than it
 * @returns higher for a better stand-in, `undefined` for none
 */
const rankOf = (latest: Semver, candidate: Semver): number | undefined => {
    const isPrerelease = candidate.prerelease.length > 0;
    const isSameMajor = candidate.release[0] === latest.release[0];
    if (isPrerelease === latest.prerelease.length > 0) {
        return isSameMajor ? 2 : 0;
    }
    return isPrerelease && isSameMajor ? 1 : undefined;
};

/**
 * The version `pnpm update --latest` installs: `latest`, or when `minimumReleaseAge` holds it back, the best version
 * published by the cutoff, or named by `minimumReleaseAgeExclude`, that isn't newer. A version with no publish time is
 * held back, while a packument with none holds nothing back, as pnpm warns and installs `latest` (its
 * `minimumReleaseAgeIgnoreMissingTime` default). pnpm also prefers a version that isn't deprecated, which this leaves
 * out.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/resolving-npm-resolver/src/pick_package_from_meta/release_age.rs#L32-L130
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/resolving-npm-resolver/src/pick_package/version_pick.rs#L80-L108
 *
 * @param packument - the package on npm
 * @param publishedBy - the latest publish time pnpm accepts, in milliseconds since the epoch, or `undefined` when no
 * version is held back
 * @param exclusions - what `minimumReleaseAgeExclude` exempts of the package: every version, or those listed
 * @returns its version and why, or `undefined` when there is none
 */
export const installableLatest = (
    packument: Packument,
    publishedBy: number | undefined,
    exclusions: true | readonly string[]
): Installable | undefined => {
    const latest = packument['dist-tags']?.latest;
    if (latest === undefined) {
        return undefined;
    }
    if (publishedBy === undefined) {
        return { version: latest, reason: 'latest' };
    }
    if (exclusions === true) {
        return { version: latest, reason: 'exempt' };
    }
    const { time } = packument;
    if (time === undefined) {
        return { version: latest, reason: 'undated' };
    }
    const reasonOf = (version: string): InstallableReason =>
        // eslint-disable-next-line unicorn/prefer-temporal -- Temporal isn't in Node.js 22, the floor, and npm's ISO 8601 times parse the same everywhere
        Date.parse(time[version] ?? '') <= publishedBy ? 'aged' : 'exempt';
    const installable = Object.keys(packument.versions ?? {}).filter(
        version => reasonOf(version) === 'aged' || exclusions.includes(version)
    );
    if (installable.includes(latest)) {
        return { version: latest, reason: reasonOf(latest) };
    }
    const target = parseVersion(latest);
    if (target === undefined) {
        return undefined;
    }
    const ranked = installable
        .map(version => {
            const parsed = parseVersion(version);
            const isCandidate = parsed !== undefined && compareSemver(parsed, target) <= 0;
            return { version, parsed, rank: isCandidate ? rankOf(target, parsed) : undefined };
        })
        .filter(
            (candidate): candidate is { version: string; parsed: Semver; rank: number } =>
                candidate.rank !== undefined
        );
    const best = ranked.toSorted((a, b) => b.rank - a.rank || compareSemver(b.parsed, a.parsed))[0]
        ?.version;
    return best === undefined ? undefined : { version: best, reason: reasonOf(best) };
};

const regexSyntax = /[$\(\)+.\/\[\\\]^\{\|\}]/gv;

/**
 * Whether a name matches a pattern of `minimumReleaseAgeExclude`: `*` for any characters, `?` for one, and a leading
 * `!` for every name but those.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/matcher/src/lib.rs#L1-L7
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/matcher/src/lib.rs#L161-L167
 *
 * @param pattern - a package name, or a pattern of them
 * @param name - a package name
 * @returns true when it matches
 */
const isMatch = (pattern: string, name: string): boolean => {
    const isNegated = pattern.startsWith('!');
    const glob = (isNegated ? pattern.slice(1) : pattern)
        .replaceAll(regexSyntax, String.raw`\$&`)
        .replaceAll('*', '.*')
        .replaceAll('?', '.');
    const matcher = new RegExp(`^${glob}$`, 'sv');
    return matcher.test(name) !== isNegated;
};

/**
 * What pnpm's `minimumReleaseAgeExclude` exempts of a package from `minimumReleaseAge`: each entry is a name or name
 * pattern, exempting every version, or a name with exact versions (`name@1.0.0 || 1.0.1`), exempting those.
 *
 * @see https://github.com/pnpm/pnpm/blob/91774e72a04d52ce61db06339696a433d383c764/pnpm/crates/config/src/version_policy.rs#L250-L358
 *
 * @param patterns - the setting's entries
 * @param name - a package name
 * @returns true when every version is exempt, else the versions that are
 */
export const releaseAgeExclusions = (
    patterns: readonly string[],
    name: string
): true | readonly string[] => {
    const versions: string[] = [];
    for (const pattern of patterns) {
        // After the first character, which starts a scope
        const at = pattern.indexOf('@', 1);
        if (!isMatch(at === -1 ? pattern : pattern.slice(0, at), name)) {
            continue;
        }
        if (at === -1) {
            return true;
        }
        versions.push(
            ...pattern
                .slice(at + 1)
                .split('||')
                .map(version => version.trim())
        );
    }
    return versions;
};
