package lamassu

// Verdict is how a row and view was decided, and why (SPEC.md section 8). It marshals to JSON as the specification
// writes it.
type Verdict struct {
	Resource string `json:"resource"`
	// Key is the row's key columns, as rules read them.
	Key  map[string]any `json:"key"`
	View string         `json:"view"`
	// Decision is allow, deny or recheck (a copy that can't decide, SPEC.md section 10).
	Decision  string    `json:"decision"`
	DecidedBy DecidedBy `json:"decidedBy"`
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

// DecidedBy is what decided a verdict: a rule (Kind allow, deny or near, with its name), or no-allow, outside-scope,
// unbounded-service, needs-fresh-row or not-found.
type DecidedBy struct {
	Kind string `json:"kind"`
	// Rule names the deciding rule, for Kind allow, deny and near.
	Rule string `json:"rule,omitempty"`
}

// RuleOutcome is one rule's outcome in a verdict.
type RuleOutcome struct {
	// Kind is deny, allow or near.
	Kind string `json:"kind"`
	Rule string `json:"rule"`
	// Outcome is allow, deny, no, unknown, not-evaluated, needs-fresh-row or outside-scope.
	Outcome string `json:"outcome"`
	// Causes say why an unknown outcome is unknown: missing-source, null and outside-scope, in that order.
	Causes []string `json:"causes,omitempty"`
	// MissingFacts name the tiers of the rule's own resource without a source that an unknown rule read.
	MissingFacts []string `json:"missingFacts,omitempty"`
}
