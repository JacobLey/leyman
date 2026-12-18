import type { CodeMap } from '#test/vectors/cases.js';
import type { CaseVector } from '#test/vectors/vectors.js';
import FS from 'node:fs/promises';
import OS from 'node:os';
import { pathToFileURL } from 'node:url';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { byCodeUnit } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { definePolicy, describePolicy } from '#internal/lib/policy.js';
import { SPEC_VERSION } from '#internal/lib/spec-version.js';
import { vectors } from '#test/helpers/vectors.js';
import { writeVectors } from '#test/vectors/output.js';
import { implementationsOf, runCase } from '#test/vectors/vectors.js';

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
    suite('Writing', () => {
        const withDirectory = async (run: (directory: URL) => Promise<void>): Promise<void> => {
            const root = await FS.mkdtemp(`${OS.tmpdir()}/lamassu-vectors-`);
            try {
                const directory = new URL('data/', pathToFileURL(`${root}/`));
                await FS.mkdir(directory);
                await FS.writeFile(new URL('stale.json', directory), '{}\n');
                await run(directory);
            } finally {
                await FS.rm(root, { recursive: true });
            }
        };

        test('Leaves the files in place when computing them throws', async () => {
            await withDirectory(async directory => {
                await expect(
                    writeVectors(directory, async () => {
                        throw new Error('mismatch');
                    })
                ).to.be.rejectedWith('mismatch');
                expect(await FS.readdir(directory)).to.deep.equal(['stale.json']);
            });
        });

        test('Replaces every file once computed', async () => {
            await withDirectory(async directory => {
                await writeVectors(directory, async () => ({
                    specVersion: SPEC_VERSION,
                    policies: {},
                    code: {},
                    invalidPolicies: [],
                    descriptions: [],
                    cases: [{ policy: 'only' }],
                }));
                const written = await FS.readdir(directory, { recursive: true });
                expect(written.toSorted(byCodeUnit)).to.deep.equal([
                    'cases',
                    'cases/only.json',
                    'descriptions.json',
                    'invalid-policies.json',
                    'policies.json',
                ]);
            });
        });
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
