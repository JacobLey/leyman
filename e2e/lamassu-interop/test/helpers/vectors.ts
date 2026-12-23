import type { PolicyDocument } from '@leyman/lamassu-random-policies';
import type { CaseVector, CodeMap } from '#test/helpers/run.js';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PolicyGenerator } from '@leyman/lamassu-random-policies';
import { Random } from '@leyman/seeded-random';
import { definePolicy, describePolicy, LamassuPolicyError, SPEC_VERSION } from 'lamassu';
import { randomCase } from '#test/helpers/case.js';
import { withMistake } from '#test/helpers/mistakes.js';
import { implementationsOf, runCase } from '#test/helpers/run.js';

const casesPerPolicy = 4;

/**
 * Generated vectors, in the parts of the test vectors' files.
 */
export interface GeneratedVectors {
    readonly policies: Readonly<Record<string, unknown>>;
    readonly code: Readonly<Record<string, CodeMap>>;
    readonly invalidPolicies: readonly unknown[];
    readonly descriptions: readonly unknown[];
    readonly cases: readonly CaseVector[];
}

/**
 * Says what each code rule of a policy does.
 *
 * @param random - decides which
 * @param policy - declares them
 * @returns the behaviors, by resource then name
 */
const randomCode = (random: Random, policy: PolicyDocument): CodeMap =>
    Object.fromEntries(
        Object.entries(policy.resources)
            .filter(([, { code }]) => code.length > 0)
            .map(([name, { code }]) => [
                name,
                Object.fromEntries(
                    code.map(rule => [
                        rule.name,
                        random.pick(['even', 'even', 'fact', 'fact', 'throw'] as const),
                    ])
                ),
            ])
    );

const randomPolicy = (random: Random) => {
    const generator = new PolicyGenerator(random);
    const drawn = generator.policy();
    const code = randomCode(random, drawn);
    const document = random.chance(25) ? withMistake(random, drawn) : drawn;
    try {
        const compiled = definePolicy(document, { code: implementationsOf(code) });
        const cases = Array.from({ length: casesPerPolicy }, () =>
            randomCase(random, generator, document)
        );
        return { document, code, compiled, cases };
    } catch (error) {
        if (!(error instanceof LamassuPolicyError)) {
            throw error;
        }
        return { document, code, error: { kind: error.kind, path: error.path } };
    }
};

/**
 * Generates policies and cases on them, and runs each on the TypeScript implementation.
 *
 * @param seed - starts the generator: the same one gives the same vectors
 * @param count - how many policies, valid or not
 * @returns each part, with what TypeScript answered
 */
export const generateVectors = async (seed: number, count: number): Promise<GeneratedVectors> => {
    const random = new Random(seed);
    const generated = Array.from({ length: count }, () => randomPolicy(random));
    const policies: Record<string, unknown> = {};
    const code: Record<string, CodeMap> = {};
    const invalidPolicies: unknown[] = [];
    const descriptions: unknown[] = [];
    const cases: CaseVector[] = [];
    for (const [index, policy] of generated.entries()) {
        const id = `seed${seed}policy${index}`;
        if ('error' in policy) {
            const { document, code: rules, error } = policy;
            invalidPolicies.push({ name: id, policy: document, code: rules, error });
            continue;
        }
        policies[id] = policy.document;
        code[id] = policy.code;
        descriptions.push({ policy: id, description: describePolicy(policy.compiled) });
        for (const [at, each] of policy.cases.entries()) {
            cases.push(
                await runCase(policy.compiled, { name: `${id}case${at}`, policy: id }, each)
            );
        }
    }
    return { policies, code, invalidPolicies, descriptions, cases };
};

/**
 * Writes vectors in the files an implementation's tests read (SPEC.md section 11).
 *
 * @param directory - where to: it is replaced whole
 * @param vectors - what `generateVectors` returned
 */
export const writeVectors = async (
    directory: string,
    { policies, code, invalidPolicies, descriptions, cases }: GeneratedVectors
): Promise<void> => {
    await rm(directory, { recursive: true, force: true });
    await mkdir(path.join(directory, 'cases'), { recursive: true });
    const files = {
        'policies.json': { policies, code },
        'invalid-policies.json': { invalidPolicies },
        'descriptions.json': { descriptions },
        'cases/generated.json': { cases },
    };
    for (const [file, content] of Object.entries(files)) {
        await writeFile(
            path.join(directory, file),
            JSON.stringify({ specVersion: SPEC_VERSION, ...content })
        );
    }
};
