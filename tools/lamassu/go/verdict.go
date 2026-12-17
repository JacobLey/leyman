package lamassu

// Verdict is how a row and view was decided, and why (SPEC.md section 8). It marshals to JSON as the specification
// writes it.
type Verdict struct {
	Resource string `json:"resource"`
	// Key is the row's key columns, as rules read them.
	Key       map[string]any `json:"key"`
	View      string         `json:"view"`
	Decision  Decision       `json:"decision"`
	DecidedBy DecidedBy      `json:"decidedBy"`
	// Definite is true for an allow, and for a denial that rests on no unknown.
	Definite bool `json:"definite"`
	// Tier is the tier the decision was made in.
	Tier int `json:"tier"`
	// Rules are the view's deny rules, then the rules in play, each in declaration order.
	Rules []RuleOutcome `json:"rules"`
	// Reasons are the deciding deny rule's reason, or for no-allow the reasons of the rules in play, without
	// duplicates.
	Reasons []string `json:"reasons"`
}

// DecidedBy is what decided a verdict: a rule (Kind allow, deny or boundary, with its name), or no-allow, outside-scope,
// unbounded-service, needs-fresh-row or not-found.
type DecidedBy struct {
	Kind DecidedByKind `json:"kind"`
	// Rule names the deciding rule, for Kind allow, deny and boundary.
	Rule string `json:"rule,omitempty"`
}

// RuleOutcome is one rule's outcome in a verdict.
type RuleOutcome struct {
	Kind    RuleKind `json:"kind"`
	Rule    string   `json:"rule"`
	Outcome Outcome  `json:"outcome"`
	// Causes say why an unknown outcome is unknown, in the order of the constants.
	Causes []Cause `json:"causes,omitempty"`
	// MissingFacts name the tiers of the rule's own resource without a source that an unknown rule read.
	MissingFacts []string `json:"missingFacts,omitempty"`
}

// Decision is how a verdict decided: allowed, denied, or recheck (a copy that can't decide, SPEC.md section 10).
type Decision string

// The decisions of a verdict.
const (
	DecisionAllow   Decision = "allow"
	DecisionDeny    Decision = "deny"
	DecisionRecheck Decision = "recheck"
)

// DecidedByKind is what decided a verdict: a rule of a kind, or one of the others.
type DecidedByKind string

// What decides a verdict. A rule decides by its kind, and [DecidedBy] names it.
const (
	DecidedByAllow            DecidedByKind = keyAllow
	DecidedByDeny             DecidedByKind = keyDeny
	DecidedByBoundary         DecidedByKind = keyBoundary
	DecidedByNoAllow          DecidedByKind = "no-allow"
	DecidedByOutsideScope     DecidedByKind = "outside-scope"
	DecidedByUnboundedService DecidedByKind = kindUnboundedService
	DecidedByNeedsFreshRow    DecidedByKind = "needs-fresh-row"
	DecidedByNotFound         DecidedByKind = "not-found"
	// DecidedByNoTransition decides a write whose transition the table doesn't list.
	DecidedByNoTransition DecidedByKind = "no-transition"
)

// RuleKind is a rule's kind: a deny rule, an allow rule, or a boundary rule, which a [Service] plays.
type RuleKind string

// The kinds of rule.
const (
	RuleAllow    RuleKind = keyAllow
	RuleDeny     RuleKind = keyDeny
	RuleBoundary RuleKind = keyBoundary
)

// Outcome is one rule's outcome in a verdict.
type Outcome string

// The outcomes of a rule.
const (
	OutcomeAllow         Outcome = keyAllow
	OutcomeDeny          Outcome = keyDeny
	OutcomeNo            Outcome = "no"
	OutcomeUnknown       Outcome = "unknown"
	OutcomeNotEvaluated  Outcome = "not-evaluated"
	OutcomeNeedsFreshRow Outcome = "needs-fresh-row"
	OutcomeOutsideScope  Outcome = "outside-scope"
)

// Cause is why a rule's outcome is unknown.
type Cause string

// The causes of an unknown outcome, in the order a verdict lists them.
const (
	CauseMissingSource Cause = "missing-source"
	CauseNull          Cause = "null"
	CauseOutsideScope  Cause = "outside-scope"
)
