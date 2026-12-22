package lamassu

import (
	"encoding/json"
	"slices"
)

// Description is what the analyzer derives from a policy (SPEC.md section 5), as plain data: the tiers and load
// order, each rule's tier, columns and copy-safety, the sources a gate must be given, the delegation graph, and whether
// each view's scope is exact. It marshals to JSON as the specification writes it.
type Description struct {
	Required        RequiredDescription            `json:"required"`
	Delegations     []Delegation                   `json:"delegations"`
	DelegationDepth int                            `json:"delegationDepth"`
	Resources       map[string]ResourceDescription `json:"resources"`
}

// RequiredDescription lists the sources a gate must be given: everything a deny rule reads.
type RequiredDescription struct {
	// ViewerFacts are in the policy's order.
	ViewerFacts []string `json:"viewerFacts"`
	// RowFacts are by resource, each resource's in its declaration order, only for a resource with one.
	RowFacts map[string][]string `json:"rowFacts"`
	// Loaders are the resources whose load a deny rule's delegation needs, by name.
	Loaders []string `json:"loaders"`
}

// Delegation is an edge of the delegation graph: a rule of view From contains `visible(To, ...)`.
type Delegation struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// ResourceDescription describes one resource.
type ResourceDescription struct {
	Tiers []TierDescription `json:"tiers"`
	// Writes is only for a resource whose rows are written.
	Writes *WritesDescription         `json:"writes,omitempty"`
	Views  map[string]ViewDescription `json:"views"`
}

// TierDescription is one tier of a resource: the fact or delegation it loads.
type TierDescription struct {
	Tier int      `json:"tier"`
	Kind TierKind `json:"kind"`
	Name string   `json:"name"`
	// ReadByDeny says whether a deny rule reads it, so a gate must be given its source (a self-delegation needs none).
	ReadByDeny bool
	// Key and Relation are a row fact's; Relation is "" when it declares none, written as null.
	Key      []string
	Relation string
	// View, Via and Self are a delegation's; Self marks one to the row at hand, which loads nothing.
	View string
	Via  []string
	Self bool
}

// MarshalJSON writes the tier as the specification does: only its kind's fields.
func (t TierDescription) MarshalJSON() ([]byte, error) {
	fields := map[string]any{"tier": t.Tier, keyKind: t.Kind, keyName: t.Name, "readByDeny": t.ReadByDeny}

	switch t.Kind {
	case TierRow:
		fields[keyKey] = t.Key
		fields[keyRelation] = nil

		if t.Relation != "" {
			fields[keyRelation] = t.Relation
		}
	case TierVisible:
		fields[keyView], fields[keyVia], fields["self"] = t.View, t.Via, t.Self
	case TierViewer:
	}

	return json.Marshal(fields) //nolint:wrapcheck // Plain values always marshal
}

// WritesDescription describes a resource's writes.
type WritesDescription struct {
	// Tiers are only those writes add, numbered on from the resource's.
	Tiers []TierDescription `json:"tiers"`
	// Ops are create, delete and the named ops.
	Ops map[string]OpDescription `json:"ops"`
}

// OpDescription is a write op's columns and the views its decision may read, and for an op whose after is
// mayLoseVisibility its reason (SPEC.md section 14.1), so a reader sees which writes may lose sight of a row, and why.
type OpDescription struct {
	Columns []string `json:"columns"`
	Views   []string `json:"views"`
	// MayLoseVisibility is "" for an op that keeps the row visible or says nothing, and is then left out of the JSON.
	MayLoseVisibility string `json:"mayLoseVisibility,omitempty"`
}

// ViewDescription describes one view.
type ViewDescription struct {
	Columns  []string          `json:"columns"`
	Allow    []RuleDescription `json:"allow"`
	Deny     []RuleDescription `json:"deny"`
	Boundary []RuleDescription `json:"boundary"`
	Scope    ViewScope         `json:"scope"`
}

// ViewScope says whether the view's scope is exact for each kind of principal.
type ViewScope struct {
	// User is for users and delegated principals, whose allow rules are in play.
	User Exactness `json:"user"`
	// Service is for services, whose boundary rules are in play.
	Service Exactness `json:"service"`
	// UnboundedService is for unbounded services, which have no rules in play.
	UnboundedService Exactness `json:"unboundedService"`
}

// Exactness says whether a scope is exact, and where it is widened.
type Exactness struct {
	Exact   bool      `json:"exact"`
	Widened []Widened `json:"widened"`
}

// RuleDescription describes one rule.
type RuleDescription struct {
	Name string `json:"name"`
	// Tier is the highest tier of the facts it reads, or 0.
	Tier int `json:"tier"`
	// Columns are every column it reads, including its row facts' key columns and its delegations' via columns.
	Columns []string `json:"columns"`
	// CopySafe says whether a stale copy of the row gives the same answer as the row (SPEC.md section 10).
	CopySafe bool `json:"copySafe"`
	// Code says whether it runs a code rule.
	Code bool `json:"code"`
	// Scope says whether its own condition derives an exact scope (a deny rule's read negated).
	Scope Exactness `json:"scope"`
}

func exactness(widened []Widened) Exactness {
	return Exactness{Exact: len(widened) == 0, Widened: widened}
}

func describeTiers(tiers []*tierEntry, from int) []TierDescription {
	out := make([]TierDescription, 0, len(tiers)-from)

	for index, entry := range tiers[from:] {
		relation, key, via := entry.relation, entry.key, entry.via
		out = append(out, TierDescription{
			Tier: from + index + 1, Kind: entry.kind, Name: entry.name, ReadByDeny: entry.readByDeny,
			Key: slices.Clone(key), Relation: relation, View: entry.viewID(), Via: slices.Clone(via), Self: entry.self,
		})
	}

	return out
}

func describeRules(resource *compiledResource, rules []*compiledRule) []RuleDescription {
	out := make([]RuleDescription, 0, len(rules))

	for _, rule := range rules {
		widened, _ := ruleWidening(resource, rule)
		out = append(out, RuleDescription{
			Name: rule.name, Tier: rule.tier, Columns: slices.Clone(rule.columns), CopySafe: rule.copySafe, Code: rule.code,
			Scope: exactness(widened),
		})
	}

	return out
}

func (p *Policy) describeResource(resource *compiledResource) ResourceDescription {
	out := ResourceDescription{
		Tiers: describeTiers(resource.tiers, 0), Writes: nil, Views: map[string]ViewDescription{},
	}

	if resource.writes != nil {
		ops := map[string]OpDescription{}
		for _, name := range resource.writes.opNames {
			op := resource.writes.ops[name]
			ops[name] = OpDescription{
				Columns: slices.Clone(op.columns), Views: slices.Clone(op.views), MayLoseVisibility: op.mayLoseVisibility,
			}
		}

		out.Writes = &WritesDescription{Tiers: describeTiers(resource.writes.tiers, len(resource.tiers)), Ops: ops}
	}

	for _, name := range resource.viewNames {
		view := resource.views[name]
		out.Views[name] = ViewDescription{
			Columns:  slices.Clone(view.columns),
			Allow:    describeRules(resource, view.allow),
			Deny:     describeRules(resource, view.deny),
			Boundary: describeRules(resource, view.boundary),
			Scope: ViewScope{
				User:             exactness(p.viewWidening(resource, view, playAllow)),
				Service:          exactness(p.viewWidening(resource, view, playBoundary)),
				UnboundedService: exactness(p.viewWidening(resource, view, playUnbounded)),
			},
		}
	}

	return out
}

// Describe returns what the analyzer derived from the policy (SPEC.md section 5, describePolicy), in slices and maps of
// its own, so changing them changes nothing the policy's gates decide.
func (p *Policy) Describe() Description {
	rowFacts := make(map[string][]string, len(p.required.rowFacts))
	for resource, facts := range p.required.rowFacts {
		rowFacts[resource] = slices.Clone(facts)
	}

	out := Description{
		Required: RequiredDescription{
			ViewerFacts: slices.Clone(p.required.viewerFacts), RowFacts: rowFacts, Loaders: slices.Clone(p.required.loaders),
		},
		Delegations: slices.Clone(p.delegations), DelegationDepth: p.depth, Resources: map[string]ResourceDescription{},
	}

	for _, name := range p.resourceNames {
		out.Resources[name] = p.describeResource(p.resources[name])
	}

	return out
}
