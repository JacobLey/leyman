import type { CompiledPolicy } from '#internal/lib/analyze.js';
import type { Key } from '#internal/lib/verdict.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { isBlank, isWellFormed } from '#internal/lib/text.js';

/**
 * Who is asking (SPEC.md, "Principals"). `scope` lists the views (`resource.view`) and write ops (`resource.op`) a
 * delegated or service principal may use, and applies at every `visible` hop.
 *
 * - `user`: a signed-in user, with their own rights.
 * - `delegated`: an agent or API key acting for `user`: the user's rights, intersected with `scope`.
 * - `service`: a service acting about `about`: each view's allow rules are replaced by that view's boundary rules for
 *   that subject (a view with none allows it nothing). Deny rules still apply.
 * - `unbounded-service`: a service with no subject (an indexer, a retention job): every view in scope is allowed unless
 *   a deny rule holds. It needs a `reason`, and the gate reports it to the audit sink when created.
 *
 * @template Subject - the policy's subject type
 * @template ViewId - the views a scope may list, as `resource.view`
 */
export type Principal<Subject = number | string, ViewId extends string = string> =
    | {
          readonly kind: 'delegated';
          readonly user: Subject;
          readonly agent: string;
          readonly scope: readonly ViewId[];
      }
    | {
          readonly kind: 'service';
          readonly name: string;
          readonly about: Subject;
          readonly scope: readonly ViewId[];
      }
    | {
          readonly kind: 'unbounded-service';
          readonly name: string;
          readonly reason: string;
          readonly scope: readonly ViewId[];
      }
    | { readonly kind: 'user'; readonly id: Subject };

/**
 * What the gate reports to its audit sink: every `unsafeBypass`, `unsafeUncheckedAggregate` and `unsafeRawWrite`, every
 * unbounded service, and every gate call that ran a code rule (with the keys it ran for).
 *
 * @template Subject - the policy's subject type
 */
export type AuditEntry<Subject = number | string> =
    | {
          readonly kind: 'bypass';
          readonly principal: Principal<Subject>;
          readonly resource: string;
          readonly keys: readonly Key[];
          readonly reason: string;
          readonly now: number;
      }
    | {
          readonly kind: 'code-rule';
          readonly principal: Principal<Subject>;
          readonly resource: string;
          readonly rule: string;
          readonly keys: readonly Key[];
          readonly now: number;
      }
    | {
          readonly kind: 'raw-write';
          readonly principal: Principal<Subject>;
          readonly resource: string;
          readonly reason: string;
          readonly now: number;
      }
    | {
          readonly kind: 'unbounded-service';
          readonly principal: Principal<Subject>;
          readonly reason: string;
          readonly now: number;
      }
    | {
          readonly kind: 'unchecked-aggregate';
          readonly principal: Principal<Subject>;
          readonly resource: string;
          readonly reason: string;
          readonly now: number;
      };

/**
 * Every id a scope may list: each view, and each write op (`create`, `delete` and the named updates) of a resource
 * whose rows are written, as `resource.name`.
 *
 * @param policy - compiled policy
 * @returns every view id and write op id, which a scope may list
 */
export const scopeIds = (policy: CompiledPolicy): ReadonlySet<string> =>
    new Set(
        policy.resources
            .values()
            .flatMap(resource => [
                ...resource.views.values().map(view => view.id),
                ...(resource.writes?.ops.values().map(op => op.id) ?? []),
            ])
    );

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The fields each kind of principal has. Any other field is refused: a `user` carrying a `scope` (an API key built from
 * a variable, where TypeScript reports no excess property) would otherwise have the user's full rights.
 */
const fieldsOf: ReadonlyMap<string, readonly string[]> = new Map([
    ['user', ['kind', 'id']],
    ['delegated', ['kind', 'user', 'agent', 'scope']],
    ['service', ['kind', 'name', 'about', 'scope']],
    ['unbounded-service', ['kind', 'name', 'reason', 'scope']],
]);

const checkNamed = (value: unknown, field: string): void => {
    if (typeof value !== 'string' || isBlank(value)) {
        throw new LamassuUsageError(`principal.${field} must be a non-blank string`);
    }
};

/**
 * Checks the principal is well-formed, with a subject of the policy's type and a scope of the policy's views.
 *
 * Each field is read once, into a frozen copy (its scope copied too) that the gate uses from then on: a principal whose
 * fields are getters, or that is changed after the gate is made, can't be checked as one kind and played or audited
 * as another.
 *
 * @param policy - compiled policy
 * @param candidate - the principal as handed in
 * @returns the principal's copy, its scope (`null` for a user) and its subject
 * @throws {LamassuUsageError} naming the field that isn't valid
 */
export const checkPrincipal = (
    policy: CompiledPolicy,
    candidate: Principal
): {
    readonly principal: Principal;
    readonly scope: ReadonlySet<string> | null;
    readonly subject: number | string | null;
} => {
    const subjectOf = (value: unknown, field: string): number | string => {
        const isOk =
            policy.subject === 'string'
                ? typeof value === 'string' && isWellFormed(value)
                : Number.isSafeInteger(value);
        if (!isOk) {
            throw new LamassuUsageError(
                `principal.${field} must be ${policy.subject === 'string' ? 'a well-formed string' : 'a safe integer'}`
            );
        }
        return value as number | string;
    };
    const scopeOf = (value: unknown): ReadonlySet<string> => {
        if (!Array.isArray(value)) {
            throw new LamassuUsageError('principal.scope must be an array of view ids');
        }
        const ids = scopeIds(policy);
        for (const id of value as readonly unknown[]) {
            if (typeof id !== 'string' || !ids.has(id)) {
                throw new LamassuUsageError(
                    `principal.scope names ${JSON.stringify(id)}, which isn't a view or write op of the policy`
                );
            }
        }
        return new Set(value as readonly string[]);
    };
    if (!isRecord(candidate)) {
        throw new LamassuUsageError('principal must be an object');
    }
    const given: Readonly<Record<string, unknown>> = Object.freeze(
        Object.fromEntries(
            Object.entries(candidate).map(([field, value]) => [
                field,
                field === 'scope' && Array.isArray(value)
                    ? Object.freeze([...(value as readonly unknown[])])
                    : value,
            ])
        )
    );
    const principal = given as unknown as Principal;
    const fields = fieldsOf.get(String(given.kind));
    // A field holding undefined counts as not given, as a source does
    const extra = Object.entries(given).find(
        ([field, value]) => fields?.includes(field) === false && value !== undefined
    );
    if (extra !== undefined) {
        throw new LamassuUsageError(
            `principal.${extra[0]} isn't a field of a ${String(given.kind)} principal`
        );
    }
    switch (principal.kind) {
        case 'user': {
            return { principal, scope: null, subject: subjectOf(principal.id, 'id') };
        }
        case 'delegated': {
            checkNamed(principal.agent, 'agent');
            return {
                principal,
                scope: scopeOf(principal.scope),
                subject: subjectOf(principal.user, 'user'),
            };
        }
        case 'service': {
            checkNamed(principal.name, 'name');
            return {
                principal,
                scope: scopeOf(principal.scope),
                subject: subjectOf(principal.about, 'about'),
            };
        }
        case 'unbounded-service': {
            checkNamed(principal.name, 'name');
            checkNamed(principal.reason, 'reason');
            return { principal, scope: scopeOf(principal.scope), subject: null };
        }
        default: {
            throw new LamassuUsageError(
                `principal.kind must be user, delegated, service or unbounded-service, not ${JSON.stringify((principal as { kind: unknown }).kind)}`
            );
        }
    }
};
