import type { CompiledPolicy, CompiledRule, TierEntry } from '#internal/lib/analyze.js';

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
}

/**
 * One tier of a resource: the fact that loads in it. Within each kind (viewer facts, row facts, delegations), the
 * entries only allow and near rules read come before those a deny rule reads.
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
                readonly views: Readonly<
                    Record<
                        string,
                        {
                            readonly columns: readonly string[];
                            readonly allow: readonly RuleDescription[];
                            readonly deny: readonly RuleDescription[];
                            readonly near: readonly RuleDescription[];
                        }
                    >
                >;
            }
        >
    >;
}

const describeRule = (rule: CompiledRule): RuleDescription => ({
    name: rule.name,
    tier: rule.tier,
    columns: [...rule.columns],
    copySafe: rule.copySafe,
    code: rule.code,
});

const describeTier = (entry: TierEntry, index: number): TierDescription => {
    const tier = index + 1;
    const { readByDeny } = entry;
    if (entry.kind === 'viewer') {
        return { tier, readByDeny, kind: 'viewer', name: entry.name };
    }
    if (entry.kind === 'row') {
        return { tier, readByDeny, kind: 'row', name: entry.name, key: entry.key };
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
                views: Object.fromEntries(
                    [...resource.views].map(([viewName, view]) => [
                        viewName,
                        {
                            columns: view.columns,
                            allow: view.allow.map(rule => describeRule(rule)),
                            deny: view.deny.map(rule => describeRule(rule)),
                            near: view.near.map(rule => describeRule(rule)),
                        },
                    ])
                ),
            },
        ])
    ),
});
