import type { PolicyTypes } from '#internal/lib/builder.js';
import type { GateOptions, Policy } from '#internal/lib/policy.js';
import * as fc from 'fast-check';
import { viewIdsOf } from '#internal/lib/testing.js';

/**
 * Random principals of every kind over a policy's views: users, delegated principals and services with any scope,
 * and unbounded services. For property tests of invariants.
 *
 * @template T - the policy's types
 * @param policy - the policy, for its views
 * @param subjects - the subjects to draw from
 * @returns an arbitrary of principals for the gate
 */
export const arbitraryPrincipal = <T extends PolicyTypes>(
    policy: Policy<T>,
    subjects: fc.Arbitrary<T['subject']>
): fc.Arbitrary<GateOptions<T>['principal']> => {
    const scope = fc.subarray(viewIdsOf(policy));
    return fc.oneof(
        fc.record({ kind: fc.constant('user'), id: subjects }),
        fc.record({
            kind: fc.constant('delegated'),
            user: subjects,
            agent: fc.constant('agent'),
            scope,
        }),
        fc.record({
            kind: fc.constant('service'),
            name: fc.constant('service'),
            about: subjects,
            scope,
        }),
        fc.record({
            kind: fc.constant('unbounded-service'),
            name: fc.constant('service'),
            reason: fc.constant('test'),
            scope,
        })
    );
};
