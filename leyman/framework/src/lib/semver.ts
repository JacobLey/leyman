/**
 * A version split into what semver orders it by.
 */
export interface Semver {
    readonly release: readonly [number, number, number];
    readonly prerelease: readonly string[];
}

const semverPattern =
    /^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<prerelease>[\w\-.]+))?(?:\+[\w\-.]+)?$/v;

/**
 * Splits a semver version into its parts, ignoring build metadata.
 *
 * @param version - a version
 * @returns its parts, or `undefined` when it isn't semver
 */
export const parseVersion = (version: string): Semver | undefined => {
    const groups = semverPattern.exec(version)?.groups;
    return (
        groups && {
            release: [Number(groups.major), Number(groups.minor), Number(groups.patch)],
            prerelease: groups.prerelease?.split('.') ?? [],
        }
    );
};

const numeric = /^\d+$/v;

/**
 * Orders two prerelease identifiers as semver does: numbers by value, before any word, and words by ASCII.
 *
 * @param a - an identifier
 * @param b - another identifier
 * @returns negative when `a` comes first
 */
const compareIdentifiers = (a: string, b: string): number => {
    const isNumber = numeric.test(a);
    if (isNumber !== numeric.test(b)) {
        return isNumber ? -1 : 1;
    }
    if (isNumber) {
        return Number(a) - Number(b);
    }
    // eslint-disable-next-line sonarjs/strings-comparison -- semver orders words by ASCII, as `<` compares them
    return a < b ? -1 : Number(a > b);
};

/**
 * Orders versions by semver precedence: a prerelease comes before its release, and build metadata doesn't count.
 *
 * @see https://semver.org/#spec-item-11
 *
 * @param a - a version
 * @param b - another version
 * @returns negative when `a` is older
 */
export const compareSemver = (a: Semver, b: Semver): number => {
    const release = a.release.findIndex((part, index) => part !== b.release[index]);
    if (release !== -1) {
        return a.release[release]! - b.release[release]!;
    }
    if (a.prerelease.length === 0 || b.prerelease.length === 0) {
        return b.prerelease.length - a.prerelease.length;
    }
    for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
        const identifier = a.prerelease[index];
        const other = b.prerelease[index];
        if (identifier === undefined || other === undefined) {
            // The shorter list of otherwise equal identifiers comes first
            return identifier === undefined ? -1 : 1;
        }
        const order = compareIdentifiers(identifier, other);
        if (order !== 0) {
            return order;
        }
    }
    return 0;
};

/**
 * Whether `version` comes before `than`. A version that isn't semver, which npm never publishes, never does.
 *
 * @param version - a version
 * @param than - another version
 * @returns true when `version` is older
 */
export const isOlder = (version: string, than: string): boolean => {
    const a = parseVersion(version);
    const b = parseVersion(than);
    return a !== undefined && b !== undefined && compareSemver(a, b) < 0;
};
