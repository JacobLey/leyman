import type { Context } from 'mocha';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { RuntimeSources } from '#internal/lib/gate.js';
import type { Principal } from '#internal/lib/principal.js';
import type { RandomWorld } from '#test/helpers/world.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { domainDocument } from '#test/helpers/domain.js';
import { isMissingRequired, randomPolicy, referenceVerdicts } from '#test/helpers/reference.js';
import { pickRows, randomPrincipal, randomRequest, randomWorld } from '#test/helpers/world.js';

type Request = typeof randomRequest extends fc.Arbitrary<infer R> ? R : never;

const users = ['ada', 'bob', 'cy'] as const;
const viewIds = ['folder.envelope', 'document.envelope', 'document.body', 'attachment.content'];

// The example domain's own policy sometimes, random policies over its schema mostly
const policies = fc.oneof(
    { weight: 1, arbitrary: fc.constant<PolicyDocument>(domainDocument) },
    { weight: 4, arbitrary: randomPolicy }
);
const clock = fc.integer({ min: 0, max: 3000 });

/**
 * Decides a random request with a gate, or reports that creating the gate failed for a missing required source.
 *
 * @param document - the policy
 * @param random - the world, and which loads it leaves out
 * @param principal - who asks
 * @param request - the resource, rows and views asked about
 * @param now - the clock
 * @returns each unit's decision and whether it is definite, or `null` when the gate refused to start
 */
const decide = async (
    document: PolicyDocument,
    random: RandomWorld,
    principal: Principal,
    request: Request,
    now: number
): Promise<readonly { readonly decision: string; readonly definite: boolean }[] | null> => {
    const policy = definePolicy(document);
    const { sources } = memorySources(policy, random.world);
    const runtime = sources as RuntimeSources;
    const changed = {
        ...runtime,
        resources: Object.fromEntries(
            Object.entries(runtime.resources ?? {}).map(([name, resource]) => [
                name,
                random.withoutLoad.includes(name as never)
                    ? { ...resource, load: undefined }
                    : resource,
            ])
        ),
    };
    const isMissing = isMissingRequired({
        policy: document,
        world: random.world,
        withoutLoad: random.withoutLoad,
    });
    const create = (): ReturnType<typeof createGate> =>
        createGate(policy, {
            now,
            sources: changed as typeof sources,
            principal: principal as never,
            audit: () => {},
        });
    if (isMissing) {
        expect(create).to.throw(LamassuUsageError, 'Missing sources');
        return null;
    }
    const verdicts = await create().explain(request.resource, pickRows(random, request), {
        views: request.views as [string, ...string[]],
    });
    return verdicts.map(({ decision, definite }) => ({ decision, definite }));
};

/**
 * Checks every unit allowed in the first result is allowed in the second.
 *
 * @param narrow - the decisions that may allow less
 * @param wide - the decisions that may allow more
 */
const expectSubset = (
    narrow: readonly { readonly decision: string }[],
    wide: readonly { readonly decision: string }[]
): void => {
    for (const [index, unit] of narrow.entries()) {
        if (unit.decision === 'allow') {
            expect(wide[index]?.decision).to.equal('allow');
        }
    }
};

suite('Reference model', () => {
    test('Decides every view as "no deny rule holds and a rule in play holds", with every fact known', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        await fc.assert(
            asyncProperty(
                policies,
                randomWorld,
                randomPrincipal,
                randomRequest,
                clock,
                async (document, random, principal, request, now) => {
                    const verdicts = await decide(document, random, principal, request, now);
                    if (verdicts === null) {
                        return;
                    }
                    const expected = referenceVerdicts(
                        {
                            policy: document,
                            world: random.world,
                            withoutLoad: random.withoutLoad,
                            principal,
                            now,
                        },
                        request.resource,
                        pickRows(random, request),
                        request.views
                    );
                    expect(verdicts.map(verdict => verdict.decision)).to.deep.equal(
                        expected.map(verdict => verdict.decision)
                    );
                    for (const [index, verdict] of verdicts.entries()) {
                        // A top-level unit stops at its decision, so it may not know a denial is definite; it never
                        // claims one that isn't
                        if (verdict.definite) {
                            expect(expected[index]?.definite).to.equal(true);
                        }
                    }
                }
            ),
            { numRuns: 1000, seed: 20_261_303 }
        );
    });

    test("Gives an agent no more than its user, whatever the agent's scope", async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        await fc.assert(
            asyncProperty(
                policies,
                randomWorld,
                fc.constantFrom(...users),
                fc.subarray(viewIds),
                randomRequest,
                clock,
                async (document, random, user, scope, request, now) => {
                    const own = await decide(
                        document,
                        random,
                        { kind: 'user', id: user },
                        request,
                        now
                    );
                    const agent = await decide(
                        document,
                        random,
                        { user, scope, kind: 'delegated', agent: 'assistant' },
                        request,
                        now
                    );
                    if (own !== null && agent !== null) {
                        expectSubset(agent, own);
                    }
                }
            ),
            { numRuns: 400, seed: 20_261_304 }
        );
    });

    test('Never allows more with fewer sources', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        const optional = fc.record({
            facts: fc.subarray(['memberWorkspaces', 'adminOrgs']),
            documentFacts: fc.subarray(['share', 'orgAncestors']),
            folderFacts: fc.subarray(['orgAncestors']),
            loads: fc.subarray(['folder', 'document'] as const),
        });
        await fc.assert(
            asyncProperty(
                policies,
                randomWorld,
                optional,
                randomPrincipal,
                randomRequest,
                clock,
                async (document, random, removed, principal, request, now) => {
                    const without = (
                        facts: Readonly<Record<string, unknown>> | undefined,
                        names: readonly string[]
                    ): Record<string, unknown> =>
                        Object.fromEntries(
                            Object.entries(facts ?? {}).filter(([name]) => !names.includes(name))
                        );
                    const resources = random.world.resources ?? {};
                    const fewer: RandomWorld = {
                        rows: random.rows,
                        withoutLoad: [...new Set([...random.withoutLoad, ...removed.loads])],
                        world: {
                            facts: without(random.world.facts, removed.facts),
                            resources: {
                                ...resources,
                                document: {
                                    ...resources.document,
                                    facts: without(
                                        resources.document?.facts,
                                        removed.documentFacts
                                    ) as never,
                                },
                                folder: {
                                    ...resources.folder,
                                    facts: without(
                                        resources.folder?.facts,
                                        removed.folderFacts
                                    ) as never,
                                },
                            },
                        },
                    };
                    const more = await decide(document, random, principal, request, now);
                    const less = await decide(document, fewer, principal, request, now);
                    if (more !== null && less !== null) {
                        expectSubset(less, more);
                    }
                }
            ),
            { numRuns: 400, seed: 20_261_305 }
        );
    });

    test('Never allows more with a narrower scope', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        await fc.assert(
            asyncProperty(
                policies,
                randomWorld,
                fc.constantFrom('delegated', 'service', 'unbounded-service'),
                fc.constantFrom(...users),
                fc
                    .subarray(viewIds)
                    .chain(scope => fc.tuple(fc.constant(scope), fc.subarray(scope))),
                randomRequest,
                clock,
                async (document, random, kind, user, [wide, narrow], request, now) => {
                    const principal = (scope: readonly string[]): Principal => {
                        if (kind === 'delegated') {
                            return { kind, user, scope, agent: 'assistant' };
                        }
                        return kind === 'service'
                            ? { kind, scope, name: 'mailer', about: user }
                            : { kind, scope, name: 'indexer', reason: 'reindex' };
                    };
                    const wider = await decide(document, random, principal(wide), request, now);
                    const narrower = await decide(
                        document,
                        random,
                        principal(narrow),
                        request,
                        now
                    );
                    if (wider !== null && narrower !== null) {
                        expectSubset(narrower, wider);
                    }
                }
            ),
            { numRuns: 400, seed: 20_261_306 }
        );
    });
});
