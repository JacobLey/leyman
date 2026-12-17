import type { CompiledPolicy, CompiledRule, TierEntry } from '#internal/lib/analyze.js';
import type { FactRelation } from '#internal/lib/document.js';
import type { Widened } from '#internal/lib/scope.js';
import { staticViewWidening, staticWidening } from '#internal/lib/scope.js';

/**
 * Whether a scope is exact, and where it is widened.
 */
export interface ScopeDescription {
    readonly exact: boolean;
    readonly widened: readonly Widened[];
}

/**
 * A rule as the analyzer sees it.
 */
export interface RuleDescription {
    readonly name: string;
    /**
     * The tier it can first be decided in: the highest tier of the facts it reads, or 0.
     */
    readonly tier: number;
    /**
     * Every column it reads, including the key columns of its facts and the columns it delegates through.
     */
    readonly columns: readonly string[];
    /**
     * Whether it gives the same answer on a stale copy of the row (SPEC.md, "Copies").
     */
    readonly copySafe: boolean;
    /**
     * Whether it runs a code rule.
     */
    readonly code: boolean;
    /**
     * Whether its own conditions derive an exact scope (a deny rule's read negated). A delegation counts as exact
     * here: the target view's `scope` says whether it is.
     */
    readonly scope: ScopeDescription;
}

/**
 * One tier of a resource: the fact that loads in it. Within each kind (viewer facts, row facts, delegations), the
 * entries only allow and boundary rules read come before those a deny rule reads.
 */
export type TierDescription = {
    /**
     * Whether a deny rule reads it, so a gate must be given its source (a self delegation needs none).
     */
    readonly readByDeny: boolean;
} & (
    | {
          readonly tier: number;
          readonly kind: 'row';
          readonly name: string;
          readonly key: readonly string[];
          /**
           * The relation it is read from, or `null` when it declares none.
           */
          readonly relation: FactRelation | null;
      }
    | {
          readonly tier: number;
          readonly kind: 'viewer';
          readonly name: string;
      }
    | {
          readonly tier: number;
          readonly kind: 'visible';
          readonly name: string;
          readonly view: string;
          readonly via: readonly string[];
          /**
           * Another view of the same row, which needs no loader.
           */
          readonly self: boolean;
      }
);

/**
 * What the analyzer derived from a policy: the tiers and load order, each rule's tier and copy-safety, the sources a
 * gate must be given, and the delegation graph. Plain data, for a reader or a compiler.
 */
export interface PolicyDescription {
    readonly required: {
        readonly viewerFacts: readonly string[];
        readonly rowFacts: Readonly<Record<string, readonly string[]>>;
        readonly loaders: readonly string[];
    };
    readonly delegations: readonly { readonly from: string; readonly to: string }[];
    readonly delegationDepth: number;
    readonly resources: Readonly<
        Record<
            string,
            {
                readonly tiers: readonly TierDescription[];
                /**
                 * Only for a resource whose rows are written: the tiers a write loads after the resource's own (what
                 * only write rules read, numbered on from them), and each op's columns and the views its decision may
                 * read (its target, its after view, then the views its rules delegate to).
                 */
                readonly writes?: {
                    readonly tiers: readonly TierDescription[];
                    readonly ops: Readonly<
                        Record<
                            string,
                            {
                                readonly columns: readonly string[];
                                readonly views: readonly string[];
                                /**
                                 * Only for an op that may leave the writer unable to see the row: the policy's reason.
                                 */
                                readonly mayLoseVisibility?: string;
                            }
                        >
                    >;
                };
                readonly views: Readonly<
                    Record<
                        string,
                        {
                            readonly columns: readonly string[];
                            readonly allow: readonly RuleDescription[];
                            readonly deny: readonly RuleDescription[];
                            readonly boundary: readonly RuleDescription[];
                            /**
                             * Whether the view's scope is exact for each kind of principal (SPEC.md, "Scope"):
                             * `user` for users and delegated principals, `service` for a service about a subject,
                             * `unboundedService` for an unbounded one. Every widened condition is listed, including
                             * those of the views it delegates to.
                             */
                            readonly scope: {
                                readonly user: ScopeDescription;
                                readonly service: ScopeDescription;
                                readonly unboundedService: ScopeDescription;
                            };
                        }
                    >
                >;
            }
        >
    >;
}

const scopeOf = (widened: readonly Widened[]): ScopeDescription => ({
    exact: widened.length === 0,
    widened,
});

const describeRule = (
    policy: CompiledPolicy,
    resource: string,
    view: string,
    rule: CompiledRule,
    index: number
): RuleDescription => {
    const viewDoc = policy.document.resources[resource]!.views[view]!;
    return {
        name: rule.name,
        tier: rule.tier,
        columns: [...rule.columns],
        copySafe: rule.copySafe,
        code: rule.code,
        scope: scopeOf(
            staticWidening(
                policy,
                resource,
                viewDoc[rule.kind][index]!.condition,
                rule.kind === 'deny',
                `/resources/${resource}/views/${view}/${rule.kind}/${index}/condition`
            ).widened
        ),
    };
};

const describeTier = (entry: TierEntry, index: number): TierDescription => {
    const tier = index + 1;
    const { readByDeny } = entry;
    if (entry.kind === 'viewer') {
        return { tier, readByDeny, kind: 'viewer', name: entry.name };
    }
    if (entry.kind === 'row') {
        return {
            tier,
            readByDeny,
            kind: 'row',
            name: entry.name,
            key: entry.key,
            relation: entry.relation,
        };
    }
    return {
        tier,
        readByDeny,
        kind: 'visible',
        name: entry.name,
        view: `${entry.resource}.${entry.view}`,
        via: entry.via,
        self: entry.self,
    };
};

/**
 * Describes a compiled policy as plain data.
 *
 * @param policy - compiled policy, as the analyzer returned it
 * @returns what the analyzer derived
 */
export const describeCompiled = (policy: CompiledPolicy): PolicyDescription => ({
    required: {
        viewerFacts: policy.required.viewerFacts,
        rowFacts: Object.fromEntries(policy.required.rowFacts),
        loaders: policy.required.loaders,
    },
    delegations: policy.delegations,
    delegationDepth: policy.delegationDepth,
    resources: Object.fromEntries(
        [...policy.resources].map(([name, resource]) => [
            name,
            {
                tiers: resource.tiers.map((entry, index) => describeTier(entry, index)),
                ...(resource.writes !== null && {
                    writes: {
                        tiers: resource.writes.tiers
                            .map((entry, index) => describeTier(entry, index))
                            .slice(resource.tiers.length),
                        ops: Object.fromEntries(
                            [...resource.writes.ops].map(([opName, op]) => [
                                opName,
                                {
                                    columns: [...op.columns],
                                    views: op.views,
                                    ...(op.after !== null &&
                                        'mayLoseVisibility' in op.after && {
                                            mayLoseVisibility: op.after.mayLoseVisibility,
                                        }),
                                },
                            ])
                        ),
                    },
                }),
                views: Object.fromEntries(
                    [...resource.views].map(([viewName, view]) => [
                        viewName,
                        {
                            columns: view.columns,
                            allow: view.allow.map((rule, index) =>
                                describeRule(policy, name, viewName, rule, index)
                            ),
                            deny: view.deny.map((rule, index) =>
                                describeRule(policy, name, viewName, rule, index)
                            ),
                            boundary: view.boundary.map((rule, index) =>
                                describeRule(policy, name, viewName, rule, index)
                            ),
                            scope: {
                                user: scopeOf(staticViewWidening(policy, view.id, 'allow')),
                                service: scopeOf(staticViewWidening(policy, view.id, 'boundary')),
                                unboundedService: scopeOf(
                                    staticViewWidening(policy, view.id, 'unbounded')
                                ),
                            },
                        },
                    ])
                ),
            },
        ])
    ),
});
