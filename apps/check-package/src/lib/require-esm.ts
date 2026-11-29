import type { ResolutionKind } from '@arethetypeswrong/core';
import semver from 'semver';

/**
 * The Node.js versions that `require()` an ES module without a flag: 20.19.0 on 20, 22.12.0 on 22, and 23.0.0 on
 * (https://nodejs.org/api/modules.html#loading-ecmascript-modules-using-require).
 */
const requireEsmVersions = '^20.19.0 || >=22.12.0';

/**
 * Whether every Node.js version `engines.node` allows can `require()` an ES module.
 *
 * @param engine - the package's `engines.node` range
 * @returns true if the floor has `require(esm)`
 */
export const hasRequireEsm = (engine: string | undefined): boolean =>
    engine !== undefined &&
    semver.validRange(engine) !== null &&
    semver.subset(engine, requireEsmVersions);

/**
 * What a support floor with `require(esm)` makes irrelevant to Are The Types Wrong. CommonJS on the floor loads the
 * package's ES modules through `exports`, so `require()` resolving to ESM (`CJSResolvesToESM`) is no error. The
 * `node10` resolution ignores `exports`: it models Node.js before 12.7, which is below the floor, and TypeScript's
 * `node10` resolution, which TypeScript 6 deprecates (https://aka.ms/ts6).
 */
export const requireEsmIrrelevant: {
    readonly kinds: readonly ResolutionKind[];
    readonly problems: readonly string[];
} = {
    kinds: ['node10'],
    problems: ['CJSResolvesToESM'],
};
