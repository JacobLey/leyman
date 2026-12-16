// Package lamassu is an authorization gate every row goes through before an application sees it: a policy names
// resources, their columns, the views (sets of columns) a caller can ask for, and each view's allow and deny rules,
// in a small closed language that is plain data. A gate, created per request for one principal, checks rows against
// it, loading the facts the rules read in batches and in a fixed order, and explains each decision.
//
// It implements the [specification], and passes the test vectors every lamassu implementation shares.
//
// [specification]: https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md
package lamassu

import "strings"

// SpecVersion is the version of the specification this package follows: `major.minor`, independent of the module's
// version. Policy documents carry it in their `lamassu` field.
const SpecVersion = "0.1"

// RuleContext is what a code rule reads besides its declared columns and facts.
type RuleContext struct {
	// Now is the gate's time, in milliseconds since the Unix epoch.
	Now int64
	// Subject is the principal's subject (a string or an int64), or nil for an unbounded service.
	Subject any
}

// CodeRule is a condition written in Go (SPEC.md section 1): opaque to every tool that reads the policy, never
// copy-safe, and audited by every call that runs it. It gets the columns it declares (as handed in), the facts it
// declares (as loaded) and the [RuleContext], and must be pure: it may run more than once for a row in a call. An error
// it returns fails the call with that error, unchanged.
type CodeRule func(row, facts map[string]any, context RuleContext) (bool, error)

// CodeRules are code rule implementations, by resource, then by code rule name. A nil function is not given.
type CodeRules map[string]map[string]CodeRule

// Policy is a policy checked and compiled, ready to create gates from. It is never changed, so one is safe to share
// between goroutines.
type Policy struct {
	doc           *policyDoc
	viewerFacts   map[string]*valueType
	resources     map[string]*compiledResource
	resourceNames []string
	required      requiredSources
	delegations   []Delegation
	depth         int
}

// ParsePolicy reads a policy document from JSON text and checks it (SPEC.md sections 2 and 3). An object with a key
// twice is a shape error at that object, found before anything else is checked. Errors are an [*Error] of kind
// [KindShape] or [KindMeaning], with the JSON pointer of what is wrong.
func ParsePolicy(data []byte, code CodeRules) (*Policy, error) {
	document, err := parseJSON(data)
	if err != nil {
		return nil, err
	}

	return DefinePolicy(document, code)
}

// DefinePolicy checks a policy document given as the values encoding/json decodes into `any` (objects as
// map[string]any, arrays as []any, numbers as float64 or [json.Number]; Go's integer types are taken too), with its
// code rule implementations (SPEC.md sections 2 and 3). The document is read once and not kept. Text from a source that
// isn't trusted should go through [ParsePolicy], which rejects duplicate keys that decoding into a map would drop.
func DefinePolicy(document any, code CodeRules) (*Policy, error) {
	doc, err := checkShape(document)
	if err != nil {
		return nil, err
	}

	return analyze(doc, code)
}

// view finds a view by its id, which the analyzer checked names one.
func (p *Policy) view(id string) (*compiledResource, *compiledView) {
	resourceName, viewName, _ := strings.Cut(id, ".")
	resource := p.resources[resourceName]

	return resource, resource.views[viewName]
}
