import { byCodeUnit } from '#internal/lib/document.js';

/**
 * How the test vectors are split into files (SPEC.md section 11): one file per kind, and the cases one file per
 * policy, so no file nears the size Biome stops formatting at (1 MiB). Every file starts with `specVersion`.
 */

/**
 * The test vectors as one value, before they are split into files.
 */
export interface AllVectors {
    readonly specVersion: string;
    readonly policies: Readonly<Record<string, unknown>>;
    readonly code: Readonly<Record<string, unknown>>;
    readonly invalidPolicies: readonly unknown[];
    readonly descriptions: readonly unknown[];
    readonly scopes: readonly { readonly policy: string }[];
    readonly cases: readonly { readonly policy: string }[];
}

const byPolicy = <T extends { readonly policy: string }>(items: readonly T[]): Map<string, T[]> =>
    Map.groupBy(items, item => item.policy);

/**
 * Splits the vectors into files, by path under `data/`. Cases and scopes keep their order within each policy's file.
 *
 * @param vectors - the vectors as one value
 * @returns each file's content, by path, in path order
 */
export const vectorFiles = (vectors: AllVectors): ReadonlyMap<string, unknown> => {
    const { specVersion } = vectors;
    const files = new Map<string, unknown>([
        ['descriptions.json', { specVersion, descriptions: vectors.descriptions }],
        ['invalid-policies.json', { specVersion, invalidPolicies: vectors.invalidPolicies }],
        ['policies.json', { specVersion, policies: vectors.policies, code: vectors.code }],
    ]);
    for (const [policy, cases] of byPolicy(vectors.cases)) {
        files.set(`cases/${policy}.json`, { specVersion, cases });
    }
    for (const [policy, scopes] of byPolicy(vectors.scopes)) {
        files.set(`scopes/${policy}.json`, { specVersion, scopes });
    }
    return new Map([...files].toSorted(([a], [b]) => byCodeUnit(a, b)));
};
