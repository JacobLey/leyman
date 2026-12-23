import type { Problem, ResolutionKind } from '@arethetypeswrong/core';
import type { Tarball } from './tarball.js';
import { checkPackage as attw } from '@arethetypeswrong/core';
import { problemAffectsResolutionKind, problemKindInfo } from '@arethetypeswrong/core/problems';
import { assetSubpaths, isImportable } from './entry-points.js';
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
 * Where a problem is: its entry point, or its file and the import in it that fails.
 *
 * @param problem - from Are The Types Wrong
 * @param packageName - the package's name, whose directory its paths start with
 * @returns the place, with a leading space
 */
const placeOf = (problem: Problem, packageName: string): string => {
    if ('entrypoint' in problem) {
        return ` "${problem.entrypoint}"`;
    }
    if (!('fileName' in problem)) {
        return '';
    }
    const file = problem.fileName.slice(`/node_modules/${packageName}/`.length);
    return 'moduleSpecifier' in problem
        ? ` ${file} importing "${problem.moduleSpecifier}"`
        : ` ${file}`;
};

/**
 * Checks with Are The Types Wrong that every entry point of the tarball resolves to JavaScript and
 * types under each resolution of the profile. When every Node.js `engines.node` allows can `require()` an ES
 * module, CommonJS consumers load it through `exports`, so the `node10` resolution and `require()` resolving to
 * ESM aren't checked.
 *
 * A package that can't be imported (a command, or files such as stylesheets) has no types to resolve, and neither does an
 * entry point that isn't code.
 *
 * @param tarball - the packed package
 * @param profile - the resolutions to check
 * @param engine - the package's `engines.node` range
 * @returns each problem found
 */
export const typesResolutionProblems = async (
    { contents, files, packageJson }: Tarball,
    profile: Profile,
    engine: string | undefined
): Promise<string[]> => {
    if (!isImportable(packageJson, files)) {
        return [];
    }
    const analysis = await attw(contents, {
        excludeEntrypoints: assetSubpaths(packageJson.exports),
    });
    if (analysis.types === false) {
        return ['attw: the package has no types'];
    }
    const irrelevant = hasRequireEsm(engine) ? requireEsmIrrelevant : { kinds: [], problems: [] };
    const kinds: readonly ResolutionKind[] = profiles[profile].filter(
        kind => !irrelevant.kinds.includes(kind)
    );
    // It reports a problem once for each way it finds it, such as once for each condition that reaches a file
    const problems = Map.groupBy(
        analysis.problems.filter(({ kind }) => !irrelevant.problems.includes(kind)),
        problem => `${problem.kind}${placeOf(problem, packageJson.name)}`
    );
    return problems
        .values()
        .map(([problem, ...others]) => ({
            affected: kinds.filter(kind =>
                [problem!, ...others].some(each =>
                    problemAffectsResolutionKind(each, kind, analysis)
                )
            ),
            problem: problem!,
        }))
        .filter(({ affected }) => affected.length > 0)
        .map(({ affected, problem }) => {
            const { emoji, description, docsUrl } = problemKindInfo[problem.kind];
            return `attw${placeOf(problem, packageJson.name)} (${affected.join(', ')}): ${emoji} ${description} ${docsUrl}`;
        })
        .toArray();
};
