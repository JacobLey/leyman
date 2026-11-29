import type { ResolutionKind } from '@arethetypeswrong/core';
import { checkPackage as attw, createPackageFromTarballData } from '@arethetypeswrong/core';
import { problemAffectsResolutionKind, problemKindInfo } from '@arethetypeswrong/core/problems';
import { hasRequireEsm, requireEsmIrrelevant } from './require-esm.js';

/**
 * Which module resolutions a package must work under, with the names Are The Types Wrong's CLI
 * gives them: `strict` is all of them, `node16` drops `node10`, and `esm-only` also drops CommonJS.
 * A support floor that can `require()` ES modules drops what that makes irrelevant from each.
 */
export const profiles = {
    strict: ['node10', 'node16-cjs', 'node16-esm', 'bundler'],
    node16: ['node16-cjs', 'node16-esm', 'bundler'],
    'esm-only': ['node16-esm', 'bundler'],
} as const satisfies Record<string, readonly ResolutionKind[]>;
export type Profile = keyof typeof profiles;

/**
 * Checks with Are The Types Wrong that every entry point of the tarball resolves to JavaScript and
 * types under each resolution of the profile. When every Node.js `engines.node` allows can `require()` an ES
 * module, CommonJS consumers load it through `exports`, so the `node10` resolution and `require()` resolving to
 * ESM aren't checked.
 *
 * @param tarball - the packed package
 * @param profile - the resolutions to check
 * @param engine - the package's `engines.node` range
 * @returns each problem found
 */
export const typesResolutionProblems = async (
    tarball: Uint8Array,
    profile: Profile,
    engine: string | undefined
): Promise<string[]> => {
    const analysis = await attw(createPackageFromTarballData(tarball));
    if (analysis.types === false) {
        return ['attw: the package has no types'];
    }
    const irrelevant = hasRequireEsm(engine) ? requireEsmIrrelevant : { kinds: [], problems: [] };
    const kinds: readonly ResolutionKind[] = profiles[profile].filter(
        kind => !irrelevant.kinds.includes(kind)
    );
    return analysis.problems
        .filter(problem => !irrelevant.problems.includes(problem.kind))
        .map(problem => ({
            affected: kinds.filter(kind => problemAffectsResolutionKind(problem, kind, analysis)),
            problem,
        }))
        .filter(({ affected }) => affected.length > 0)
        .map(({ affected, problem }) => {
            const where = 'entrypoint' in problem ? ` "${problem.entrypoint}"` : '';
            const { emoji, description, docsUrl } = problemKindInfo[problem.kind];
            return `attw${where} (${affected.join(', ')}): ${emoji} ${description} ${docsUrl}`;
        });
};
