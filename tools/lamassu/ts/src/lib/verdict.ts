import type { CompiledRule, RuleKind } from '#internal/lib/analyze.js';

/**
 * A row's key: its key columns and their values.
 */
export type Key = Readonly<Record<string, unknown>>;

/**
 * What decided a row and view.
 *
 * - `allow`, `deny`, `near`: that rule.
 * - `no-allow`: no deny rule held, and no allow (or near) rule did either.
 * - `outside-scope`: the view isn't in the delegated or service principal's scope.
 * - `unbounded-service`: an unbounded service, for which every view in scope is allowed unless a deny rule holds.
 * - `needs-fresh-row`: only from copies, when the copy can't decide and the row must be checked by key.
 */
export type DecidedBy =
    | { readonly kind: 'allow' | 'deny' | 'near'; readonly rule: string }
    | { readonly kind: 'needs-fresh-row' | 'no-allow' | 'outside-scope' | 'unbounded-service' };

/**
 * One rule's outcome for a row and view.
 *
 * - `allow` / `deny`: it held.
 * - `no`: it didn't hold.
 * - `skipped`: it could only be decided with facts the gate wasn't given a source for (`missingFacts`).
 * - `not-evaluated`: the row and view were decided without it (normal mode stops at the first decision).
 * - `needs-fresh-row`: only from copies, a rule that isn't copy-safe.
 * - `outside-scope`: the view isn't in the principal's scope, so no rule ran.
 */
export type RuleOutcome =
    | {
          readonly kind: RuleKind;
          readonly rule: string;
          readonly outcome: 'skipped';
          readonly missingFacts: readonly string[];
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
     * The tier the decision was made in: 0 before any fact was loaded, `n` after the resource's `n`th fact (see
     * `describePolicy()`).
     */
    readonly tier: number;
    /**
     * Every deny rule, then every allow (or near) rule, each in the order the policy declares them.
     */
    readonly rules: readonly RuleOutcome[];
    /**
     * Codes safe to show the user: the deciding deny rule's `reason`, or for `no-allow`, the `reason` of each allow
     * (or near) rule that has one, in order. Empty when allowed.
     */
    readonly reasons: readonly string[];
}

/**
 * How a row and view were decided, before the verdict is written.
 */
export interface Decision {
    readonly decision: Verdict['decision'];
    readonly decidedBy: DecidedBy;
    readonly tier: number;
}

/**
 * A rule's state at the end of an evaluation: its outcome, or `null` when it wasn't evaluated to an answer.
 */
export interface RuleResult {
    readonly rule: CompiledRule;
    readonly outcome: Exclude<RuleOutcome['outcome'], 'not-evaluated'> | null;
    /**
     * For `skipped`: the facts it waited on that have no source, in tier order.
     */
    readonly missing: readonly string[];
}

const outcomeOf = ({ rule, outcome, missing }: RuleResult): RuleOutcome =>
    outcome === 'skipped'
        ? Object.freeze({
              kind: rule.kind,
              rule: rule.name,
              missingFacts: Object.freeze([...missing]),
              outcome,
          })
        : Object.freeze({ kind: rule.kind, rule: rule.name, outcome: outcome ?? 'not-evaluated' });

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
 * Writes the verdict for a row and view (SPEC.md, "Verdicts"). Frozen, so a memoized verdict can be handed out again.
 *
 * @param target - resource name, row key and view name
 * @param target.resource - the resource the row is of
 * @param target.key - the row's key
 * @param target.view - the view decided
 * @param decided - the decision, what decided it and the tier
 * @param denies - the view's deny rules, in declaration order
 * @param allows - the allow (or near) rules in play, in declaration order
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
        tier: decided.tier,
        rules: Object.freeze([...denies, ...allows].map(result => outcomeOf(result))),
        reasons: Object.freeze(reasonsOf(decided, denies, allows)),
    });
