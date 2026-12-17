package lamassu

// play says which rules decide a view besides its deny rules: its allow rules (a user, a delegated principal), its
// boundary rules (a service), or none (an unbounded service).
type play int

const (
	playAllow play = iota
	playBoundary
	playUnbounded
)

// Widen reasons: why a scope is widened to true at a leaf (SPEC.md section 12).
const (
	WidenCode           = keyCode
	WidenNegatedVisible = "negated-visible"
	WidenOpaqueFact     = "opaque-fact"
	WidenTwoRowFacts    = "two-row-facts"
)

// Widened is a leaf of a condition that a scope widens to true, and why (SPEC.md section 12).
type Widened struct {
	// Path is the leaf's JSON pointer in the policy document.
	Path string `json:"path"`
	// Reason is one of WidenCode, WidenNegatedVisible, WidenOpaqueFact and WidenTwoRowFacts.
	Reason string `json:"reason"`
}

// staticWidening lists the leaves of a condition a scope widens, judged from the policy alone (SPEC.md section 5,
// "Scope exactness"), and the views it delegates to where not negated. Delegations count as exact here: the target
// view's own entry says whether it is.
func staticWidening(resource *compiledResource, condition *conditionDoc, negated bool, path string,
	widened *[]Widened, delegates *[]string,
) {
	switch condition.op {
	case keyAnd, keyOr, keyNot:
		for index, part := range condition.parts {
			staticWidening(resource, part, negated != (condition.op == keyNot), partPath(condition, path, index),
				widened, delegates)
		}
	case keyCode:
		*widened = append(*widened, Widened{Path: path, Reason: WidenCode})
	case keyVisible:
		if negated {
			*widened = append(*widened, Widened{Path: path, Reason: WidenNegatedVisible})
		} else {
			*delegates = append(*delegates, condition.view)
		}
	case keyConst:
	default:
		if reason := leafWidening(resource, condition); reason != "" {
			*widened = append(*widened, Widened{Path: path, Reason: reason})
		}
	}
}

// leafWidening judges a comparison or isNull reading row facts, in this order: two different row facts, a row fact
// that declares no relation, one set fact on both sides (SPEC.md section 5).
func leafWidening(resource *compiledResource, condition *conditionDoc) string {
	reads := rowFactReads(resource, condition)

	switch {
	case len(reads) == 0:
		return ""
	case len(reads) > 1 && reads[0] != reads[1]:
		return WidenTwoRowFacts
	case resource.rowFacts[reads[0]].relation == "":
		return WidenOpaqueFact
	case len(reads) > 1 && resource.rowFacts[reads[0]].typ.kind == setType:
		// A record or boolean fact on both sides is read through its relation as one row; a set fact isn't
		return WidenTwoRowFacts
	default:
		return ""
	}
}

// rowFactReads lists the row facts a leaf's operands read, left to right.
func rowFactReads(resource *compiledResource, condition *conditionDoc) []string {
	var reads []string

	for _, operand := range condition.operands {
		if _, ok := resource.rowFacts[operand.name]; ok && operand.from == fromFact {
			reads = append(reads, operand.name)
		}
	}

	return reads
}

// ruleWidening lists what one rule widens: its condition, read negated for a deny rule.
func ruleWidening(resource *compiledResource, rule *compiledRule) ([]Widened, []string) {
	widened, delegates := []Widened{}, []string{}
	staticWidening(resource, rule.doc.condition, rule.kind == RuleDeny, rule.path+"/condition", &widened, &delegates)

	return widened, delegates
}

// viewWidening lists what a view's scope widens for a kind of principal (SPEC.md section 5): what its deny rules and
// rules in play widen, each rule followed by the views it delegates to (not under a `not`), each view walked once.
func (p *Policy) viewWidening(resource *compiledResource, view *compiledView, play play) []Widened {
	out := []Widened{}
	seen := map[string]bool{}

	var visit func(resource *compiledResource, view *compiledView)

	visit = func(resource *compiledResource, view *compiledView) {
		if seen[view.id] {
			return
		}

		seen[view.id] = true

		for _, rule := range append(append([]*compiledRule{}, view.deny...), view.inPlay(play)...) {
			widened, delegates := ruleWidening(resource, rule)
			out = append(out, widened...)

			for _, target := range delegates {
				targetResource, targetView := p.view(target)
				visit(targetResource, targetView)
			}
		}
	}

	visit(resource, view)

	return out
}
