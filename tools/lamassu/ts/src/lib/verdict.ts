import type { CompiledRule, RuleKind } from '#internal/lib/analyze.js';
import type { Cause } from '#internal/lib/evaluate.js';

/**
 * A row's key: its key columns and their values.
 */
export type Key = Readonly<Record<string, unknown>>;

/**
 * What decided a row and view.
 *
 * - `allow`, `deny`, `boundary`: that rule.
 * - `no-allow`: no deny rule held, and no allow (or boundary) rule did either.
 * - `outside-scope`: the view isn't in the delegated or service principal's scope.
 * - `unbounded-service`: an unbounded service, for which every view in scope is allowed unless a deny rule holds.
 * - `needs-fresh-row`: only from copies, when the copy can't decide and the row must be checked by key.
 * - `not-found`: only from `fromKeys` in `require` mode, a key with no row.
 */
export type DecidedBy =
    | { readonly kind: 'allow' | 'boundary' | 'deny'; readonly rule: string }
    | {
          readonly kind:
              | 'needs-fresh-row'
              | 'no-allow'
              | 'not-found'
              | 'outside-scope'
              | 'unbounded-service';
      };

/**
 * One rule's outcome for a row and view.
 *
 * - `allow` / `deny`: it held.
 * - `no`: it didn't hold.
 * - `unknown`: its condition is unknown, for the `causes` listed: a null operand (`null`), a fact the gate has no
 *   source for (`missing-source`, naming the rule's own such facts in `missingFacts`), or a delegation to a view
 *   outside the principal's scope (`outside-scope`). A delegation decided on unknowns passes its causes on. An unknown
 *   allow or boundary rule doesn't hold; an unknown deny rule does.
 * - `not-evaluated`: the row and view were decided without it (normal mode stops at the first decision).
 * - `needs-fresh-row`: only from copies, a rule that isn't copy-safe.
 * - `outside-scope`: the view isn't in the principal's scope, so no rule ran.
 */
export type RuleOutcome =
    | {
          readonly kind: RuleKind;
          readonly rule: string;
          readonly outcome: 'unknown';
          readonly causes: readonly Cause[];
          readonly missingFacts?: readonly string[];
      }
    | {
          readonly kind: RuleKind;
          readonly rule: string;
          readonly outcome:
              | 'allow'
              | 'deny'
              | 'needs-fresh-row'
              | 'no'
              | 'not-evaluated'
              | 'outside-scope';
      };

/**
 * Why a row and view were allowed or denied. Normal mode names the deciding rule and marks the rules it didn't need
 * `not-evaluated`; explain mode evaluates every rule, with the same decision, deciding rule and tier.
 */
export interface Verdict {
    readonly resource: string;
    readonly key: Key;
    readonly view: string;
    /**
     * `recheck` only from copies.
     */
    readonly decision: 'allow' | 'deny' | 'recheck';
    readonly decidedBy: DecidedBy;
    /**
     * Whether the decision rests on no unknown: it was allowed, or a deny rule that definitely holds, or every rule in
     * play being definitely false, decided it. Fixed when the decision is made, in explain mode too.
     */
    readonly definite: boolean;
    /**
     * The tier the decision was made in: 0 before any fact was loaded, `n` after the resource's `n`th fact (see
     * `describePolicy()`).
     */
    readonly tier: number;
    /**
     * Every deny rule, then every allow (or boundary) rule, each in the order the policy declares them.
     */
    readonly rules: readonly RuleOutcome[];
    /**
     * Codes safe to show the user: the deciding deny rule's `reason`, or for `no-allow`, the `reason` of each allow
     * (or boundary) rule that has one, in order. Empty when allowed.
     */
    readonly reasons: readonly string[];
}

/**
 * How a row and view were decided, before the verdict is written.
 */
export interface Decision {
    readonly decision: Verdict['decision'];
    readonly decidedBy: DecidedBy;
    readonly definite: boolean;
    readonly tier: number;
}

/**
 * A rule's state at the end of an evaluation: its outcome, or `null` when it wasn't evaluated to an answer.
 */
export interface RuleResult {
    readonly rule: CompiledRule;
    readonly outcome: Exclude<RuleOutcome['outcome'], 'not-evaluated'> | null;
    /**
     * For `unknown`: why, in code-unit order.
     */
    readonly causes: readonly Cause[];
    /**
     * For `unknown`: the rule's own facts it read that have no source, in tier order.
     */
    readonly missing: readonly string[];
}

const outcomeOf = ({ rule, outcome, causes, missing }: RuleResult): RuleOutcome => {
    if (outcome !== 'unknown') {
        return Object.freeze({
            kind: rule.kind,
            rule: rule.name,
            outcome: outcome ?? 'not-evaluated',
        });
    }
    return Object.freeze({
        kind: rule.kind,
        rule: rule.name,
        outcome,
        causes: Object.freeze([...causes]),
        ...(missing.length > 0 && { missingFacts: Object.freeze([...missing]) }),
    });
};

const reasonsOf = (
    decided: Decision,
    denies: readonly RuleResult[],
    allows: readonly RuleResult[]
): string[] => {
    const { decidedBy } = decided;
    if (decidedBy.kind === 'deny') {
        const held = denies.find(({ rule }) => rule.name === decidedBy.rule)!;
        return held.rule.reason === null ? [] : [held.rule.reason];
    }
    if (decidedBy.kind === 'no-allow') {
        return [
            ...new Set(allows.map(({ rule }) => rule.reason).filter(reason => reason !== null)),
        ];
    }
    return [];
};

/**
 * Writes the verdict for a row and view (SPEC.md, "Verdicts"), frozen.
 *
 * @param target - resource name, row key and view name
 * @param target.resource - the resource the row is of
 * @param target.key - the row's key
 * @param target.view - the view decided
 * @param decided - the decision, what decided it and the tier
 * @param denies - the view's deny rules, in declaration order
 * @param allows - the allow (or boundary) rules in play, in declaration order
 * @returns the verdict, frozen
 */
export const buildVerdict = (
    target: { readonly resource: string; readonly key: Key; readonly view: string },
    decided: Decision,
    denies: readonly RuleResult[],
    allows: readonly RuleResult[]
): Verdict =>
    Object.freeze({
        resource: target.resource,
        key: target.key,
        view: target.view,
        decision: decided.decision,
        decidedBy: Object.freeze({ ...decided.decidedBy }),
        definite: decided.definite,
        tier: decided.tier,
        rules: Object.freeze([...denies, ...allows].map(result => outcomeOf(result))),
        reasons: Object.freeze(reasonsOf(decided, denies, allows)),
    });
