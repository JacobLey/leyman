import type { PolicyDocument } from '#internal/lib/document.js';
import type { RuntimeSources } from '#internal/lib/gate.js';
import type { Principal } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { ScopeWorld } from '#test/helpers/scope-memory.js';
import type { RandomWorld } from '#test/helpers/world.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { domainDocument } from '#test/helpers/domain.js';
import { isMissingRequired, randomPolicy, subjectOf } from '#test/helpers/reference.js';
import {
    scopeLabCode,
    scopeLabPolicy,
    scopeLabPrincipal,
    scopeLabWorld,
} from '#test/helpers/scope-lab.js';
import { isInScope } from '#test/helpers/scope-memory.js';
import { randomPrincipal, randomRequest, randomWorld } from '#test/helpers/world.js';

type Row = Readonly<Record<string, unknown>>;

const relationalFacts: readonly string[] = [
    'folder.orgAncestors',
    'document.share',
    'document.legalHold',
    'document.orgAncestors',
];

/**
 * Takes the relation away from some row facts, so the rules reading them widen.
 *
 * @param document - a policy over the example domain's schema
 * @param opaque - the facts to leave without a relation, as `resource.fact`
 * @returns the policy, those facts opaque
 */
const withOpaque = (document: PolicyDocument, opaque: readonly string[]): PolicyDocument => ({
    ...document,
    resources: Object.fromEntries(
        Object.entries(document.resources).map(([name, resource]) => [
            name,
            {
                ...resource,
                facts: resource.facts.map(({ relation, ...fact }) =>
                    relation === undefined || opaque.includes(`${name}.${fact.name}`)
                        ? fact
                        : { ...fact, relation }
                ),
            },
        ])
    ),
});

// The example domain's own policy sometimes, random policies over its schema mostly, and some row facts opaque
const policies = fc
    .tuple(
        fc.oneof(
            { weight: 1, arbitrary: fc.constant<PolicyDocument>(domainDocument) },
            { weight: 4, arbitrary: randomPolicy }
        ),
        fc.oneof(fc.constant<string[]>([]), fc.subarray([...relationalFacts]))
    )
    .map(([document, opaque]) => withOpaque(document, opaque));

const gateOf = (
    document: PolicyDocument,
    random: RandomWorld,
    principal: Principal,
    now: number
): ReturnType<typeof createGate> => {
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
    return createGate(policy, {
        now,
        sources: changed as typeof sources,
        principal: principal as never,
        audit: () => {},
    });
};

/**
 * Checks a scope against the rows the gate allowed: every one is in it, and when it is exact, no other.
 *
 * @param setting - what the scope's filter reads
 * @param scope - a scope the gate derived
 * @param rows - every row of the resource
 * @param allowed - the rows the gate allowed
 */
const expectScope = (
    setting: ScopeWorld,
    scope: Scope,
    rows: readonly Row[],
    allowed: readonly Row[]
): void => {
    const inScope = rows.filter(row => isInScope(setting, scope, row)).map(row => row.id);
    const ids = allowed.map(row => row.id);
    expect(inScope, JSON.stringify(scope)).to.include.members(ids);
    if (scope.exact) {
        expect(inScope, JSON.stringify(scope)).to.have.members(ids);
    }
};

const kindOf = {
    user: 'user',
    delegated: 'user',
    service: 'service',
    'unbounded-service': 'unboundedService',
} as const;

suite('Scope', () => {
    test('Holds every row the gate allows, and only those when exact', async () => {
        const counts = { runs: 0, exact: 0 };
        await fc.assert(
            fc.asyncProperty(
                policies,
                randomWorld,
                randomPrincipal,
                randomRequest,
                fc.integer({ min: 0, max: 3000 }),
                async (document, random, principal, request, now) => {
                    const setting = {
                        policy: document,
                        world: random.world,
                        withoutLoad: random.withoutLoad,
                    };
                    if (isMissingRequired(setting)) {
                        return;
                    }
                    const gate = gateOf(document, random, principal, now);
                    const views = request.views as [string, ...string[]];
                    const rows = random.rows[request.resource];
                    const scope = await gate.scope(request.resource, { views });
                    const { visible } = await gate.filter(request.resource, rows, { views });
                    expectScope(
                        { policy: document, world: random.world, subject: subjectOf(principal) },
                        scope,
                        rows,
                        visible
                    );
                    counts.runs += 1;
                    counts.exact += scope.exact ? 1 : 0;
                }
            ),
            { numRuns: 2000 }
        );
        // The domain's facts are mostly relational, so most scopes are exact
        expect(counts.exact).to.be.greaterThan(counts.runs / 2);
    });

    test('Holds over set columns, correlated facts and code, and is exact wherever the description says', async () => {
        const counts = { runs: 0, exact: 0 };
        await fc.assert(
            fc.asyncProperty(
                scopeLabPolicy,
                scopeLabWorld,
                scopeLabPrincipal,
                fc.constantFrom<[string, ...string[]]>(['base'], ['full'], ['full', 'base']),
                fc.integer({ min: 0, max: 4 }),
                async (document, { world, rows }, principal, views, now) => {
                    const policy = definePolicy(document, { code: scopeLabCode });
                    const { sources } = memorySources(policy, world);
                    let gate: ReturnType<typeof createGate> | null = null;
                    try {
                        gate = createGate(policy, {
                            now,
                            sources,
                            principal: principal as never,
                            audit: () => {},
                        });
                    } catch (error) {
                        // A deny rule reads a fact the world leaves out
                        expect(error).to.be.instanceOf(LamassuUsageError);
                    }
                    if (gate === null) {
                        return;
                    }
                    const scope = await gate.scope('item', { views });
                    const { visible } = await gate.filter('item', rows, { views });
                    expectScope(
                        { world, policy: document, subject: subjectOf(principal) },
                        scope,
                        rows,
                        visible
                    );
                    // The description judges from the policy alone, so it is never exact where the scope isn't
                    const described = describePolicy(policy).resources.item!.views;
                    const isDescribedExact = views.every(
                        view => described[view]!.scope[kindOf[principal.kind]].exact
                    );
                    expect(!isDescribedExact || scope.exact, JSON.stringify(scope)).to.equal(true);
                    counts.runs += 1;
                    counts.exact += scope.exact ? 1 : 0;
                }
            ),
            { numRuns: 2000 }
        );
        expect(counts.exact).to.be.greaterThan(counts.runs / 4);
    });
});
