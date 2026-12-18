import type { Context } from 'mocha';
import type { CodeMap } from '#test/vectors/cases.js';
import type { CaseVector } from '#test/vectors/vectors.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { definePolicy, describePolicy } from '#internal/lib/policy.js';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { vectorFiles as committedFiles, vectors } from '#test/helpers/vectors.js';
import { vectorFiles } from '#test/vectors/files.js';
import { computeVectors, implementationsOf, runCase } from '#test/vectors/vectors.js';

interface Vectors {
    readonly policies: Readonly<Record<string, unknown>>;
    readonly code: Readonly<Record<string, CodeMap>>;
    readonly invalidPolicies: readonly {
        readonly name: string;
        readonly policy: unknown;
        readonly code?: CodeMap;
        readonly error: { readonly kind: string; readonly path: string };
    }[];
    readonly descriptions: readonly { readonly policy: string; readonly description: unknown }[];
    readonly cases: readonly CaseVector[];
}

const data = vectors as unknown as Vectors;

const policyOf = (id: string) =>
    definePolicy(data.policies[id], { code: implementationsOf(data.code[id]) });

suite('Test vectors', () => {
    test('Are what the cases compute (regenerate with nx run lamassu:generate-vectors)', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        expect(vectorFiles(await computeVectors(SPEC_VERSION))).to.deep.equal(committedFiles);
    });

    suite('Invalid policies', () => {
        for (const { name, policy, code, error } of data.invalidPolicies) {
            test(name, () => {
                expect(() => definePolicy(policy, { code: implementationsOf(code) }))
                    .to.throw(LamassuPolicyError)
                    .that.deep.includes({ kind: error.kind, path: error.path });
            });
        }
    });

    suite('Descriptions', () => {
        for (const { policy, description } of data.descriptions) {
            test(policy, () => {
                expect(
                    // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is deliberate: the description must be JSON-safe data
                    JSON.parse(JSON.stringify(describePolicy(policyOf(policy))))
                ).to.deep.equal(description);
            });
        }
    });

    suite('Cases', () => {
        for (const vectorCase of data.cases) {
            test(vectorCase.name, async () => {
                expect(await runCase(policyOf(vectorCase.policy), vectorCase)).to.deep.equal(
                    vectorCase
                );
            });
        }
    });
});
