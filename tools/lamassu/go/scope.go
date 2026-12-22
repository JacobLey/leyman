package lamassu

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"sync"
)

// Scopes: the rows a request may see, as a filter a translator turns into a query (SPEC.md section 12).

// Scope is the set of rows a request may see for some views: a row is in it when some branch holds and the filter
// holds, with SPEC.md section 4's three-valued meaning. When Exact, the gate allows every row it holds for;
// otherwise it is widened (to true) at each leaf of Widened, and a superset the gate then narrows.
//
// Its fields are exported because a scope is SPEC.md's IR, for an app's own translator to read. Translators expect one
// from [Gate.Scope]. A scope only narrows the candidates a page or count fetches: the gate still decides every row,
// and [Gate.CountExact] hands the count function the gate's own scope.
type Scope struct {
	Resource string   `json:"resource"`
	Views    []string `json:"views"`
	// Subject is the principal's subject, which relations matched on the subject compare with.
	Subject  any       `json:"subject"`
	Widened  []Widened `json:"widened"`
	Exact    bool      `json:"exact"`
	Branches []Filter  `json:"branches"`
	Filter   Filter    `json:"filter"`
}

// Filter is a node of a scope (SPEC.md section 12). Op is its key there: "const" (Value), "and" and "or" (Parts),
// a comparison "eq", "ne", "lt", "le", "gt", "ge", "in" or "intersects" (two Terms), "isNull" (one Term), "not" (one
// Part, an "in", "intersects" or "isNull"), "related" and "unrelated" (Fact and Where), or "visible" (View, Via and
// Where).
type Filter struct {
	Op    FilterOp
	Value bool
	Parts []Filter
	Terms []Term
	Fact  string
	View  string
	Via   []string
	Where *Filter
}

// Term is an operand of a filter. Kind is "column" or "field" (Name), "element" (the set element of a relation row,
// inside related), or "value" (Value: a string, an int64, a boolean, or a non-empty sorted []string or []int64).
type Term struct {
	Kind  TermKind
	Name  string
	Value any
}

// FilterOp is a [Filter]'s op, its key in SPEC.md section 12.
type FilterOp string

// The ops of a [Filter]: the comparisons (relations) are the ones from FilterEq to FilterIntersects.
const (
	FilterConst      FilterOp = keyConst
	FilterAnd        FilterOp = keyAnd
	FilterOr         FilterOp = keyOr
	FilterNot        FilterOp = keyNot
	FilterEq         FilterOp = "eq"
	FilterNe         FilterOp = "ne"
	FilterLt         FilterOp = "lt"
	FilterLe         FilterOp = "le"
	FilterGt         FilterOp = "gt"
	FilterGe         FilterOp = "ge"
	FilterIn         FilterOp = "in"
	FilterIntersects FilterOp = "intersects"
	FilterIsNull     FilterOp = keyIsNull
	FilterRelated    FilterOp = "related"
	FilterUnrelated  FilterOp = "unrelated"
	FilterVisible    FilterOp = keyVisible
)

// TermKind is what a [Term] is.
type TermKind string

// The kinds of [Term].
const (
	TermColumn  TermKind = keyColumn
	TermField   TermKind = keyField
	TermElement TermKind = "element"
	TermValue   TermKind = "value"
)

// atLeastOne and twoTerms are arities of a filter's parts or terms.
const (
	atLeastOne = -1
	twoTerms   = 2
)

// arityOf is how many parts and terms a filter of an op has, as SPEC.md section 12 writes it, and so as MarshalJSON
// and the translator read it; false for an op that isn't one.
func arityOf(op FilterOp) (int, int, bool) {
	switch op {
	case FilterConst, FilterRelated, FilterUnrelated, FilterVisible:
		return 0, 0, true
	case FilterAnd, FilterOr:
		return atLeastOne, 0, true
	case FilterNot:
		return 1, 0, true
	case FilterIsNull:
		return 0, 1, true
	case FilterEq, FilterNe, FilterLt, FilterLe, FilterGt, FilterGe, FilterIn, FilterIntersects:
		return 0, twoTerms, true
	}

	return 0, 0, false
}

func arityMatches(want, got int) bool {
	return got == want || (want == atLeastOne && got > 0)
}

// MarshalJSON writes the filter as SPEC.md section 12 does. A filter whose fields don't match its op's shape (a
// `not` without its part, say) is a [KindUsage] error, which [encoding/json.Marshal] wraps.
func (f Filter) MarshalJSON() ([]byte, error) {
	if problem := f.malformed(); problem != "" {
		return nil, usageError("the filter%s", problem)
	}

	var body any

	switch f.Op {
	case keyConst:
		body = f.Value
	case keyAnd, keyOr:
		body = f.Parts
	case keyNot:
		body = f.Parts[0]
	case keyIsNull:
		body = f.Terms[0]
	case FilterRelated, FilterUnrelated:
		body = map[string]any{keyFact: f.Fact, "where": f.Where}
	case keyVisible:
		body = map[string]any{keyView: f.View, keyVia: f.Via, "where": f.Where}
	case FilterEq, FilterNe, FilterLt, FilterLe, FilterGt, FilterGe, FilterIn, FilterIntersects:
		body = f.Terms
	}

	return marshalNode(map[string]any{string(f.Op): body})
}

// malformed says how a filter's own fields don't match SPEC.md section 12's shape for its op, as a phrase to follow
// the filter's name, or "" when they do: an op that isn't one, other than the parts and terms the op has, or no Where
// for an op that reads one. It doesn't look inside its parts, terms or Where. A scope's fields are exported, so one
// built by hand can hold anything.
func (f Filter) malformed() string {
	parts, terms, isKnown := arityOf(f.Op)
	if !isKnown {
		return fmt.Sprintf(" has op %s, which isn't a filter op", jsonText(f.Op))
	}

	if !arityMatches(parts, len(f.Parts)) || !arityMatches(terms, len(f.Terms)) {
		return fmt.Sprintf(", of op %s, has %d parts and %d terms", f.Op, len(f.Parts), len(f.Terms))
	}

	if f.Where == nil && slices.Contains([]FilterOp{FilterRelated, FilterUnrelated, FilterVisible}, f.Op) {
		return fmt.Sprintf(", of op %s, has no Where", f.Op)
	}

	return ""
}

// MarshalJSON writes the term as SPEC.md section 12 does.
func (t Term) MarshalJSON() ([]byte, error) {
	var body any = t.Name

	switch t.Kind {
	case TermElement:
		body = true
	case TermValue:
		body = t.Value
	case TermColumn, TermField:
	}

	return marshalNode(map[string]any{string(t.Kind): body})
}

func marshalNode(node map[string]any) ([]byte, error) {
	data, err := json.Marshal(node)
	if err != nil {
		return nil, fmt.Errorf("lamassu: writing a scope: %w", err)
	}

	return data, nil
}

func constFilter(value bool) Filter {
	return Filter{Op: keyConst, Value: value, Parts: nil, Terms: nil, Fact: "", View: "", Via: nil, Where: nil}
}

func junctionFilter(op FilterOp, parts []Filter) Filter {
	return Filter{Op: op, Value: false, Parts: parts, Terms: nil, Fact: "", View: "", Via: nil, Where: nil}
}

func notFilter(test Filter) Filter {
	return junctionFilter(keyNot, []Filter{test})
}

func testFilter(op FilterOp, terms ...Term) Filter {
	return Filter{Op: op, Value: false, Parts: nil, Terms: terms, Fact: "", View: "", Via: nil, Where: nil}
}

func relationFilter(op FilterOp, fact string, where Filter) Filter {
	return Filter{Op: op, Value: false, Parts: nil, Terms: nil, Fact: fact, View: "", Via: nil, Where: &where}
}

func columnTerm(name string) Term {
	return Term{Kind: TermColumn, Name: name, Value: nil}
}

func elementTerm() Term {
	return Term{Kind: TermElement, Name: "", Value: nil}
}

func (f Filter) isConst(value bool) bool {
	return f.Op == keyConst && f.Value == value
}

// part is a derived filter and the leaves it widened.
type part struct {
	filter  Filter
	widened []Widened
}

func exactly(filter Filter) part {
	return part{filter: filter, widened: nil}
}

func widen(path, reason string) part {
	return part{filter: constFilter(true), widened: []Widened{{Path: path, Reason: reason}}}
}

// allOf folds an `and` (SPEC.md section 12, "Folding").
func allOf(parts []part) part {
	rest := []Filter{}
	widened := []Widened{}

	for _, item := range parts {
		if item.filter.isConst(false) {
			return exactly(constFilter(false))
		}

		if !item.filter.isConst(true) {
			rest = append(rest, item.filter)
		}

		widened = append(widened, item.widened...)
	}

	return part{filter: joined(keyAnd, rest, true), widened: widened}
}

// anyOf folds an `or` (SPEC.md section 12, "Folding").
func anyOf(parts []part) part {
	live := []part{}
	isTrue := false

	for _, item := range parts {
		if item.filter.isConst(true) && len(item.widened) == 0 {
			return exactly(constFilter(true))
		}

		if !item.filter.isConst(false) {
			live = append(live, item)
			isTrue = isTrue || item.filter.isConst(true)
		}
	}

	widened := []Widened{}
	filters := make([]Filter, len(live))

	for index, item := range live {
		widened = append(widened, item.widened...)
		filters[index] = item.filter
	}

	if isTrue {
		return part{filter: constFilter(true), widened: widened}
	}

	return part{filter: joined(keyOr, filters, false), widened: widened}
}

// joined is the `and` or `or` of filters: a single one stands alone, and none is the junction's identity.
func joined(operator string, filters []Filter, identity bool) Filter {
	if len(filters) == 0 {
		return constFilter(identity)
	}

	if len(filters) == 1 {
		return filters[0]
	}

	return junctionFilter(FilterOp(operator), filters)
}

type classKind uint8

const (
	classFixed classKind = iota
	classRow
	classTerm
	classUnknown
)

// classified is an operand as a scope reads it: a known value, a row fact not grouped yet, a term, or unknown (a fact
// without a source).
type classified struct {
	kind  classKind
	value any
	fact  string
	term  Term
}

func fixedValue(value any) classified {
	return classified{kind: classFixed, value: value, fact: "", term: Term{Kind: "", Name: "", Value: nil}}
}

// valueTerm is a known value as a term: a set's elements sorted, integers by value and strings by code unit.
func valueTerm(value any) Term {
	set, isSet := value.(valueSet)
	if !isSet {
		return Term{Kind: TermValue, Name: "", Value: value}
	}

	strs, ints := []string{}, []int64{}

	for element := range set {
		if text, ok := element.(string); ok {
			strs = append(strs, text)
		} else {
			number, _ := element.(int64)
			ints = append(ints, number)
		}
	}

	if len(ints) > 0 {
		slices.Sort(ints)

		return Term{Kind: TermValue, Name: "", Value: ints}
	}

	slices.SortFunc(strs, byCodeUnit)

	return Term{Kind: TermValue, Name: "", Value: strs}
}

func isEmptySet(value any) bool {
	set, ok := value.(valueSet)

	return ok && len(set) == 0
}

// compareKnown compares known values by SPEC.md section 4, false for unknown (a null).
func compareKnown(operator string, left, right any, negated bool) bool {
	if left == nil || right == nil {
		return false
	}

	var held bool

	switch operator {
	case keyIn:
		set, _ := right.(valueSet)
		_, held = set[left]
	case keyIntersects:
		leftSet, _ := left.(valueSet)
		rightSet, _ := right.(valueSet)
		held = intersects(leftSet, rightSet)
	default:
		held = compare(operator, left, right)
	}

	return held != negated
}

// flipped is a comparison negated.
func flipped(op string) string {
	return map[string]string{
		keyEq: keyNe, keyNe: keyEq, "lt": "ge", "ge": "lt", "gt": "le", "le": "gt",
	}[op]
}

// comparison derives a leaf of known values and terms (right is nil for isNull).
func comparison(operator string, left classified, right *classified, negated bool) Filter {
	if right == nil {
		return nullTest(left, negated)
	}

	if left.kind == classFixed && right.kind == classFixed {
		return constFilter(compareKnown(operator, left.value, right.value, negated))
	}

	operands := []classified{left, *right}
	if slices.ContainsFunc(operands, func(operand classified) bool {
		return operand.kind == classFixed && operand.value == nil
	}) {
		return constFilter(false)
	}

	terms := make([]Term, len(operands))
	isEmpty := false

	for index, operand := range operands {
		terms[index] = operand.term

		if operand.kind == classFixed {
			isEmpty = isEmpty || isEmptySet(operand.value)
			terms[index] = valueTerm(operand.value)
		}
	}

	if isEmpty {
		return emptySetComparison(terms, negated)
	}

	return termsComparison(operator, left, right, terms, negated)
}

// nullTest is `isNull` of a known value or a term.
func nullTest(operand classified, negated bool) Filter {
	if operand.kind == classFixed {
		return constFilter((operand.value == nil) != negated)
	}

	if negated {
		return notFilter(testFilter(keyIsNull, operand.term))
	}

	return testFilter(keyIsNull, operand.term)
}

// termsComparison is a comparison of terms: flipped when negated, and a negated `in` or `intersects` a `not` of the
// test, with a negated `in` of two terms also testing its element isn't null.
func termsComparison(operator string, left classified, right *classified, terms []Term, negated bool) Filter {
	if operator != keyIn && operator != keyIntersects {
		if negated {
			operator = flipped(operator)
		}

		return testFilter(FilterOp(operator), terms...)
	}

	test := testFilter(FilterOp(operator), terms...)
	if !negated {
		return test
	}

	if operator == keyIn && left.kind == classTerm && right.kind == classTerm {
		return junctionFilter(keyAnd, []Filter{notFilter(testFilter(keyIsNull, left.term)), notFilter(test)})
	}

	return notFilter(test)
}

// emptySetComparison is `in` or `intersects` against an empty set: false, or negated, that no term is null.
func emptySetComparison(terms []Term, negated bool) Filter {
	if !negated {
		return constFilter(false)
	}

	nonNull := []part{}

	for _, term := range terms {
		if term.Kind != TermValue {
			nonNull = append(nonNull, exactly(notFilter(testFilter(keyIsNull, term))))
		}
	}

	return allOf(nonNull).filter
}

// setLeaf derives a leaf reading a relational set fact once, against a known value or a term.
func setLeaf(operator, fact string, other classified, negated bool) Filter {
	if other.kind == classFixed && (other.value == nil || isEmptySet(other.value)) {
		return constFilter(other.value != nil && negated)
	}

	term := other.term
	if other.kind == classFixed {
		term = valueTerm(other.value)
	}

	where := testFilter(keyIn, elementTerm(), term)
	if operator == keyIn {
		where = testFilter(keyEq, elementTerm(), term)
	}

	if !negated {
		return relationFilter(FilterRelated, fact, where)
	}

	unrelated := relationFilter(FilterUnrelated, fact, where)
	if other.kind == classTerm {
		return junctionFilter(keyAnd, []Filter{notFilter(testFilter(keyIsNull, term)), unrelated})
	}

	return unrelated
}

type factReading uint8

const (
	readingAbsent factReading = iota + 1
	readingPresent
)

// deriver derives scopes for a gate's principal, with its viewer facts loaded.
type deriver struct {
	gate   *Gate
	viewer map[string]checked
}

func (d *deriver) isInScope(viewID string) bool {
	return d.gate.inScope(viewID)
}

// isUnmatchable is a relational fact that matches no row for the request: matched on the subject, and there is none.
func (d *deriver) isUnmatchable(fact *factDoc) bool {
	return fact.relation == relationKeyAndSubject && d.gate.checked.subject == nil
}

func pickField(value any, operand operandDoc) any {
	record, ok := value.(map[string]any)
	if !operand.hasField || !ok {
		return value
	}

	return record[operand.field]
}

func (d *deriver) classify(resource *compiledResource, operand operandDoc, readings map[string]factReading) classified {
	switch operand.from {
	case fromColumn, fromAfter:
		return classified{kind: classTerm, value: nil, fact: "", term: columnTerm(operand.name)}
	case fromLiteral:
		if operand.isSet {
			elements, _ := operand.literal.([]any)

			return fixedValue(newValueSet(elements))
		}

		return fixedValue(operand.literal)
	case fromNow:
		return fixedValue(d.gate.now)
	case fromSubject:
		return fixedValue(d.gate.checked.subject)
	case fromFact:
	}

	if _, ok := d.gate.policy.viewerFacts[operand.name]; ok {
		loaded, ok := d.viewer[operand.name]
		if !ok {
			return classified{kind: classUnknown, value: nil, fact: "", term: Term{Kind: "", Name: "", Value: nil}}
		}

		return fixedValue(pickField(loaded.value, operand))
	}

	return d.classifyRowFact(resource, operand, readings)
}

func (d *deriver) classifyRowFact(resource *compiledResource, operand operandDoc,
	readings map[string]factReading,
) classified {
	fact := resource.rowFacts[operand.name]
	if d.gate.sources.rowFact(resource.name, operand.name) == nil {
		return classified{kind: classUnknown, value: nil, fact: "", term: Term{Kind: "", Name: "", Value: nil}}
	}

	if readings[operand.name] == readingAbsent || d.isUnmatchable(fact) {
		return fixedValue(pickField(absentOf(fact.typ).value, operand))
	}

	if readings[operand.name] == readingPresent {
		if fact.typ.kind != recordType {
			return fixedValue(true)
		}

		if !operand.hasField {
			return fixedValue(map[string]any{})
		}

		return classified{
			kind: classTerm, value: nil, fact: "", term: Term{Kind: TermField, Name: operand.field, Value: nil},
		}
	}

	return classified{kind: classRow, value: nil, fact: operand.name, term: Term{Kind: "", Name: "", Value: nil}}
}

// reads are what a condition reads, for grouping: whether it reads columns, whether it delegates or runs a code rule,
// and the row facts it reads.
type reads struct {
	hasColumns bool
	isOpaque   bool
	rowFacts   []string
}

func (d *deriver) collectReads(condition *conditionDoc, out *reads) {
	switch condition.op {
	case keyAnd, keyOr, keyNot:
		for _, item := range condition.parts {
			d.collectReads(item, out)
		}
	case keyVisible, keyCode:
		out.isOpaque = true
	case keyConst:
	default:
		for _, operand := range condition.operands {
			d.collectOperand(operand, out)
		}
	}
}

func (d *deriver) collectOperand(operand operandDoc, out *reads) {
	_, isViewer := d.gate.policy.viewerFacts[operand.name]

	switch {
	case operand.from == fromColumn || operand.from == fromAfter:
		out.hasColumns = true
	case operand.from == fromFact && !isViewer && !slices.Contains(out.rowFacts, operand.name):
		out.rowFacts = append(out.rowFacts, operand.name)
	}
}

// groupFact is the relational record or boolean fact a condition is grouped by, or "" (SPEC.md section 12): the only row
// fact it reads, besides those that match no row for the request, whose values are known.
func (d *deriver) groupFact(resource *compiledResource, condition *conditionDoc, readings map[string]factReading,
	columnsAllowed bool,
) string {
	found := reads{hasColumns: false, isOpaque: false, rowFacts: nil}
	d.collectReads(condition, &found)

	rowFacts := slices.DeleteFunc(found.rowFacts, func(name string) bool {
		return d.isUnmatchable(resource.rowFacts[name])
	})

	if len(rowFacts) != 1 || found.isOpaque || (!columnsAllowed && found.hasColumns) {
		return ""
	}

	name := rowFacts[0]
	fact := resource.rowFacts[name]
	_, isRead := readings[name]

	if fact.relation == "" || fact.typ.kind == setType || isRead ||
		d.gate.sources.rowFact(resource.name, name) == nil {
		return ""
	}

	return name
}

func (d *deriver) derive(resource *compiledResource, condition *conditionDoc, negated bool, path string,
	readings map[string]factReading,
) part {
	switch condition.op {
	case keyNot:
		return d.derive(resource, condition.parts[0], !negated, path+"/not", readings)
	case keyConst:
		return exactly(constFilter(condition.value != negated))
	}

	isJunction := condition.op == keyAnd || condition.op == keyOr
	if group := d.groupFact(resource, condition, readings, !isJunction); group != "" {
		return d.grouped(resource, condition, negated, path, readings, group)
	}

	switch condition.op {
	case keyAnd, keyOr:
		parts := make([]part, len(condition.parts))
		for index, item := range condition.parts {
			parts[index] = d.derive(resource, item, negated, partPath(condition, path, index), readings)
		}

		if (condition.op == keyAnd) == negated {
			return anyOf(parts)
		}

		return allOf(parts)
	case keyCode:
		return d.code(resource, condition.code, path)
	case keyVisible:
		return d.delegation(resource, condition, negated, path)
	}

	return d.leaf(resource, condition, negated, path, readings)
}

// code is false when a fact the code rule declares has no source, and otherwise widened.
func (d *deriver) code(resource *compiledResource, name, path string) part {
	for _, declared := range resource.code[name].facts {
		entry := resource.tiers[declared.tier-1]
		if !d.gate.sources.isProvided(resource.name, entry) {
			return exactly(constFilter(false))
		}
	}

	return widen(path, WidenCode)
}

func (d *deriver) leaf(resource *compiledResource, condition *conditionDoc, negated bool, path string,
	readings map[string]factReading,
) part {
	operands := make([]classified, len(condition.operands))
	for index, operand := range condition.operands {
		operands[index] = d.classify(resource, operand, readings)
	}

	if slices.ContainsFunc(operands, func(operand classified) bool { return operand.kind == classUnknown }) {
		return exactly(constFilter(false))
	}

	rowFacts, other := rowFactsOf(operands)
	if len(rowFacts) > 1 {
		return widen(path, WidenTwoRowFacts)
	}

	if len(rowFacts) == 1 {
		if resource.rowFacts[rowFacts[0]].relation == "" {
			return widen(path, WidenOpaqueFact)
		}

		if other < 0 {
			return widen(path, WidenTwoRowFacts)
		}

		return exactly(setLeaf(condition.op, rowFacts[0], operands[other], negated))
	}

	if len(operands) == 1 {
		return exactly(comparison(condition.op, operands[0], nil, negated))
	}

	return exactly(comparison(condition.op, operands[0], &operands[1], negated))
}

// rowFactsOf are the row facts operands read, each once, and the index of an operand that isn't one (-1 for none).
func rowFactsOf(operands []classified) ([]string, int) {
	rowFacts := []string{}
	other := -1

	for index, operand := range operands {
		if operand.kind != classRow {
			other = index
		} else if !slices.Contains(rowFacts, operand.fact) {
			rowFacts = append(rowFacts, operand.fact)
		}
	}

	return rowFacts, other
}

// grouped derives a condition reading one relational record or boolean fact twice, reading it present and absent:
// `or(related(F, present), and(unrelated(F, true), absent))`.
func (d *deriver) grouped(resource *compiledResource, condition *conditionDoc, negated bool, path string,
	readings map[string]factReading, fact string,
) part {
	withReading := func(value factReading) map[string]factReading {
		out := map[string]factReading{fact: value}
		maps.Copy(out, readings)

		return out
	}

	present := d.derive(resource, condition, negated, path, withReading(readingPresent))
	absent := d.derive(resource, condition, negated, path, withReading(readingAbsent))
	related := exactly(constFilter(false))

	if !present.filter.isConst(false) {
		related = part{filter: relationFilter(FilterRelated, fact, present.filter), widened: present.widened}
	}

	return anyOf([]part{
		related, allOf([]part{exactly(relationFilter(FilterUnrelated, fact, constFilter(true))), absent}),
	})
}

// viewParts are a view's rules in play's filters as branches, and its deny rules' filters, read negated: none for a
// view outside the principal's scope.
func (d *deriver) viewParts(viewID string) ([]part, []part) {
	if !d.isInScope(viewID) {
		return nil, nil
	}

	resource, view := d.gate.policy.view(viewID)
	denies := make([]part, len(view.deny))

	for index, rule := range view.deny {
		denies[index] = d.derive(resource, rule.doc.condition, true, rule.path+"/condition", nil)
	}

	if d.gate.checked.play == playUnbounded {
		return []part{exactly(constFilter(true))}, denies
	}

	rules := view.inPlay(d.gate.checked.play)
	branches := make([]part, len(rules))

	for index, rule := range rules {
		branches[index] = d.derive(resource, rule.doc.condition, false, rule.path+"/condition", nil)
	}

	return branches, denies
}

func (d *deriver) viewFilter(viewID string) part {
	branches, denies := d.viewParts(viewID)

	return allOf(append([]part{anyOf(branches)}, denies...))
}

func (d *deriver) delegation(resource *compiledResource, condition *conditionDoc, negated bool, path string) part {
	target, _ := d.gate.policy.view(condition.view)
	isSelf := target.name == resource.name && slices.Equal(condition.via, target.key)

	if !d.isInScope(condition.view) || (!isSelf && d.gate.sources.load(target.name) == nil) {
		if !negated {
			return exactly(constFilter(false))
		}

		nulls := make([]part, len(condition.via))
		for index, column := range condition.via {
			nulls[index] = exactly(testFilter(keyIsNull, columnTerm(column)))
		}

		return exactly(anyOf(nulls).filter)
	}

	if negated {
		return widen(path, WidenNegatedVisible)
	}

	where := d.viewFilter(condition.view)
	if isSelf || where.filter.isConst(false) {
		return where
	}

	return part{
		filter: Filter{
			Op: keyVisible, Value: false, Parts: nil, Terms: nil, Fact: "", View: condition.view, Via: condition.via,
			Where: &where.filter,
		},
		widened: where.widened,
	}
}

func (d *deriver) scope(resource *compiledResource, views []string) Scope {
	viewIDs := make([]string, len(views))
	for index, view := range views {
		viewIDs[index] = resource.name + "." + view
	}

	branches, denies := d.viewParts(viewIDs[0])
	union := anyOf(branches)

	filterParts := slices.Clone(denies)
	for _, viewID := range viewIDs[1:] {
		filterParts = append(filterParts, d.viewFilter(viewID))
	}

	filter := allOf(filterParts)
	out := Scope{
		Resource: resource.name, Views: views, Subject: d.gate.checked.subject, Widened: []Widened{}, Exact: true,
		Branches: []Filter{}, Filter: constFilter(false),
	}

	if union.filter.isConst(false) || filter.filter.isConst(false) {
		return out
	}

	kept := []part{union}
	if !union.filter.isConst(true) {
		kept = slices.DeleteFunc(branches, func(branch part) bool { return branch.filter.isConst(false) })
	}

	for _, item := range append(kept, filter) {
		for _, leaf := range item.widened {
			if !slices.ContainsFunc(out.Widened, func(seen Widened) bool { return seen.Path == leaf.Path }) {
				out.Widened = append(out.Widened, leaf)
			}
		}
	}

	for _, item := range kept {
		out.Branches = append(out.Branches, item.filter)
	}

	out.Exact, out.Filter = len(out.Widened) == 0, filter.filter

	return out
}

// scopeViewerFacts are the viewer facts the deny rules and rules in play read, in the views asked for and those they
// delegate to within the principal's scope, in the policy's facts order.
func (g *Gate) scopeViewerFacts(resource *compiledResource, views []string) []string {
	walker := &factWalker{gate: g, found: map[string]bool{}, seen: map[string]bool{}}
	for _, view := range views {
		walker.visit(resource.name + "." + view)
	}

	out := []string{}

	for _, fact := range g.policy.doc.facts {
		if walker.found[fact.name] {
			out = append(out, fact.name)
		}
	}

	return out
}

// factWalker finds the facts the rules of views read, walking each view once.
type factWalker struct {
	gate  *Gate
	found map[string]bool
	seen  map[string]bool
}

func (w *factWalker) visit(viewID string) {
	if w.seen[viewID] || !w.gate.inScope(viewID) {
		return
	}

	w.seen[viewID] = true
	_, view := w.gate.policy.view(viewID)

	for _, rule := range slices.Concat(view.deny, view.inPlay(w.gate.checked.play)) {
		w.walk(rule.doc.condition)
	}
}

func (w *factWalker) walk(condition *conditionDoc) {
	switch condition.op {
	case keyAnd, keyOr, keyNot:
		for _, item := range condition.parts {
			w.walk(item)
		}
	case keyVisible:
		w.visit(condition.view)
	case keyConst, keyCode:
	default:
		for _, operand := range condition.operands {
			if operand.from == fromFact {
				w.found[operand.name] = true
			}
		}
	}
}

// Scope derives the scope of some views for the gate's principal (SPEC.md section 12), first loading through the
// memo every viewer fact with a source it reads. It reads no row.
func (g *Gate) Scope(ctx context.Context, resource string, views []string) (Scope, error) {
	compiled, err := g.resourceOf(resource)
	if err != nil {
		return Scope{}, err
	}

	if _, _, err := viewRequest(compiled, Views{Required: views, Optional: nil}); err != nil {
		return Scope{}, err
	}

	return g.deriveScope(ctx, compiled, views)
}

// deriveScope loads, through the memo, every viewer fact with a source that the scope reads, then derives it (SPEC.md
// section 12).
func (g *Gate) deriveScope(ctx context.Context, resource *compiledResource, views []string) (Scope, error) {
	var entries []*tierEntry

	for _, name := range g.scopeViewerFacts(resource, views) {
		if g.sources.viewerFact(name) == nil {
			continue
		}

		entries = append(entries, &tierEntry{
			kind: TierViewer, name: name, readByDeny: false, typ: g.policy.viewerFacts[name], key: nil, relation: "",
			resource: "", view: "", via: nil, self: false,
		})
	}

	load := g.loadInTurn
	if g.loadConcurrency > 1 {
		load = g.loadTogether
	}

	if err := load(ctx, entries); err != nil {
		return Scope{}, err
	}

	scoped := &deriver{gate: g, viewer: map[string]checked{}}

	g.memo.mu.Lock()
	for _, entry := range entries {
		scoped.viewer[entry.name] = g.memo.viewer[entry.name].value
	}
	g.memo.mu.Unlock()

	return scoped.scope(resource, slices.Clone(views)), nil
}

// loadInTurn loads viewer facts one at a time, in order. It asks for every one of them even after one fails, and then
// fails with the first failure in that order, so the load log and the error don't depend on which fails (SPEC.md
// section 12). A context that ends stops it at once.
func (g *Gate) loadInTurn(ctx context.Context, entries []*tierEntry) error {
	var failed error

	for _, entry := range entries {
		err := g.loadViewerFact(ctx, entry)
		if err == nil {
			continue
		}

		if ctx.Err() != nil {
			return err
		}

		if failed == nil {
			failed = err
		}
	}

	return failed
}

// loadTogether loads viewer facts with up to the gate's loadConcurrency in flight at once, starting them in order, the
// next as soon as one settles; a load another call has in flight is awaited, and counts as in flight. Like
// [Gate.loadInTurn], it asks for every one of them even after one fails, waits for all to settle, and fails with the
// first failure in their order, not the first in time. A context that ends returns at once and starts no more loads;
// those in flight go on under [shareLoad], and the goroutines awaiting them return as their context ends too.
func (g *Gate) loadTogether(ctx context.Context, entries []*tierEntry) error {
	var (
		errs    = make([]error, len(entries))
		slots   = make(chan struct{}, g.loadConcurrency)
		pending sync.WaitGroup
	)

	for index, entry := range entries {
		select {
		case slots <- struct{}{}:
		case <-ctx.Done():
		}

		// Checked after a slot is taken too, since a slot freed by a load that ended the context can be taken first
		if err := ctx.Err(); err != nil {
			return fmt.Errorf("lamassu: awaiting a load: %w", err)
		}

		pending.Go(func() {
			defer func() { <-slots }()

			errs[index] = g.loadViewerFact(ctx, entry)
		})
	}

	settled := make(chan struct{})

	go func() {
		pending.Wait()
		close(settled)
	}()

	select {
	case <-settled:
	case <-ctx.Done():
		return fmt.Errorf("lamassu: awaiting a load: %w", ctx.Err())
	}

	for _, err := range errs {
		if err != nil {
			return err
		}
	}

	return nil
}
