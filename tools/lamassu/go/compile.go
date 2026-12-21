package lamassu

import (
	"slices"
	"strconv"
	"strings"
)

// The compiled form of rules: conditions with names resolved to tiers, and what each rule reads (SPEC.md section 5).

type nodeOp int

const (
	opAnd nodeOp = iota
	opOr
	opNot
	opConst
	opCompare
	opIn
	opIntersects
	opIsNull
	opVisible
	opCode
)

// argument is where a rule reads a value from.
type argument struct {
	from   operandFrom
	column string
	// index is a column's index in its resource (see compiledResource.index).
	index int
	// tier is a fact's.
	tier     int
	field    string
	hasField bool
	// value is a literal's, as rules read it.
	value any
}

type node struct {
	op    nodeOp
	parts []*node
	// compare is a comparison's operator: eq, ne, lt, le, gt or ge.
	compare string
	// args are a comparison's, in's or intersects' two, or isNull's one.
	args  []argument
	value bool
	// tier is a delegation's.
	tier int
	code *compiledCode
}

type codeFact struct {
	name string
	tier int
}

type compiledCode struct {
	resource       string
	name           string
	columns        []string
	facts          []codeFact
	implementation CodeRule
}

type compiledRule struct {
	kind      RuleKind
	name      string
	reason    string
	hasReason bool
	condition *node
	// tiers are those of the facts it reads, ascending; tier is the highest, or 0.
	tiers []int
	tier  int
	// columns are the columns it reads, then the key columns of its row facts and the via columns of its
	// delegations, in tier order, each once.
	columns  []string
	copySafe bool
	code     bool
	// doc and path are the rule as written, for scope derivations.
	doc  *ruleDoc
	path string
}

// TierKind is what a tier loads: a viewer fact, a row fact, or the rows of a delegation (`visible`).
type TierKind string

// The kinds of tier.
const (
	TierViewer  TierKind = "viewer"
	TierRow     TierKind = "row"
	TierVisible TierKind = keyVisible
)

// tierEntry is one tier of a resource: the fact or delegation it loads (SPEC.md section 5, "Tiers").
type tierEntry struct {
	kind       TierKind
	name       string
	readByDeny bool
	typ        *valueType
	// key and relation are a row fact's.
	key      []string
	relation string
	// resource, view, via and self are a delegation's.
	resource string
	view     string
	via      []string
	self     bool
}

// columns are the row's columns the tier is keyed by: a row fact's key columns, a delegation's via columns.
func (e *tierEntry) columns() []string {
	if e.kind == TierRow {
		return e.key
	}

	return e.via // nil for a viewer fact
}

// viewID is a delegation's target, `resource.view`.
func (e *tierEntry) viewID() string {
	return e.resource + "." + e.view
}

func visibleName(view string, via []string) string {
	return "visible(" + view + ", via " + strings.Join(via, ", ") + ")"
}

// argType is an operand's type, as type checking sees it.
type argType struct {
	typ *valueType
	// numberLiteral is an integer literal, which compares with integers and timestamps alike.
	numberLiteral bool
	// emptySet is `[]`, a set of any element type.
	emptySet bool
}

func (a argType) describe() string {
	if a.emptySet {
		return "an empty set"
	}

	return a.typ.name()
}

func plainType(typ *valueType) argType {
	return argType{typ: typ, numberLiteral: false, emptySet: false}
}

// refs are what rules read: facts by name, and delegations by their tier name, with their condition.
type refs map[string]*conditionDoc

// ruleSite is a rule where it sits in the document.
type ruleSite struct {
	kind RuleKind
	rule *ruleDoc
	path string
	// isChange marks a rule that sees an update's change, and so may read `after`.
	isChange bool
}

// resourceScope is a resource being compiled.
type resourceScope struct {
	doc         *policyDoc
	viewerFacts map[string]*valueType
	name        string
	resource    *resourceDoc
	draft       *resourceDraft
}

func (s *resourceScope) factType(name string) (*valueType, bool) {
	if typ, ok := s.viewerFacts[name]; ok {
		return typ, true
	}

	fact, ok := s.draft.rowFacts[name]
	if !ok {
		return nil, false
	}

	return fact.typ, true
}

// partPath is the JSON pointer of a junction's or `not`'s part.
func partPath(condition *conditionDoc, path string, index int) string {
	if condition.op == keyNot {
		return path + "/not"
	}

	return path + "/" + condition.op + "/" + strconv.Itoa(index)
}

// operandPath is the JSON pointer of a comparison's or `isNull`'s operand.
func operandPath(condition *conditionDoc, path string, index int) string {
	if condition.op == keyIsNull {
		return path + "/isNull"
	}

	return path + "/" + condition.op + "/" + strconv.Itoa(index)
}

// collect checks each name a condition reads exists, and records the facts and delegations it reads (SPEC.md section
// 3: depth first, operands left to right).
func (s *resourceScope) collect(condition *conditionDoc, path string, out refs, isChange bool) error {
	switch condition.op {
	case keyAnd, keyOr, keyNot:
		for index, part := range condition.parts {
			if err := s.collect(part, partPath(condition, path, index), out, isChange); err != nil {
				return err
			}
		}
	case keyConst:
	case keyVisible:
		return s.collectVisible(condition, path+"/visible", out)
	case keyCode:
		return s.collectCode(condition, path+"/code", out)
	default:
		for index, operand := range condition.operands {
			if err := s.collectOperand(operand, operandPath(condition, path, index), out, isChange); err != nil {
				return err
			}
		}
	}

	return nil
}

func (s *resourceScope) collectCode(condition *conditionDoc, pointer string, out refs) error {
	code := s.draft.code[condition.code]
	if code == nil {
		return meaningError(pointer, "%s has no code rule %q", s.name, condition.code)
	}

	for _, fact := range code.facts {
		out[fact] = nil
	}

	return nil
}

func (s *resourceScope) collectOperand(operand operandDoc, pointer string, out refs, isChange bool) error {
	switch operand.from {
	case fromColumn:
		if _, ok := s.resource.columns[operand.name]; !ok {
			return meaningError(pointer+"/column", "%s has no column %q", s.name, operand.name)
		}
	case fromAfter:
		if !isChange {
			return meaningError(pointer, "only the rules of an update that see the change (update, a group's rules or "+
				"transitions) read after")
		}

		if _, ok := s.resource.columns[operand.name]; !ok {
			return meaningError(pointer+"/after", "%s has no column %q", s.name, operand.name)
		}
	case fromFact:
		if _, ok := s.factType(operand.name); !ok {
			return meaningError(pointer+"/fact", "%s has no fact %q", s.name, operand.name)
		}

		out[operand.name] = nil
	case fromNow, fromSubject, fromLiteral:
	}

	return nil
}

func (s *resourceScope) collectVisible(condition *conditionDoc, pointer string, out refs) error {
	resourceName, viewName, _ := strings.Cut(condition.view, ".")

	target, ok := s.doc.resources[resourceName]
	if !ok {
		return meaningError(pointer+"/view", "no resource %q", resourceName)
	}

	if _, ok := target.views[viewName]; !ok {
		return meaningError(pointer+"/view", "%s has no view %q", resourceName, viewName)
	}

	for index, column := range condition.via {
		if _, ok := s.resource.columns[column]; !ok {
			return meaningError(pointer+"/via/"+strconv.Itoa(index), "%s has no column %q", s.name, column)
		}
	}

	if len(condition.via) != len(target.key) {
		return meaningError(pointer+"/via", "names %d columns, but %s's key has %d", len(condition.via), resourceName,
			len(target.key))
	}

	for index, column := range condition.via {
		// Every via column exists, and key columns are scalars that aren't nullable
		via := s.resource.columns[column]
		key := target.columns[target.key[index]]

		if via.kind != key.kind || via.scalar != key.scalar {
			return meaningError(pointer+"/via/"+strconv.Itoa(index), "%s must have the type of %s.%s", column,
				resourceName, target.key[index])
		}
	}

	out[visibleName(condition.view, condition.via)] = condition

	return nil
}

// ruleCompiler compiles rules against one tier list.
type ruleCompiler struct {
	scope *resourceScope
	// index is the resource's column indexes.
	index  map[string]int
	tiers  []*tierEntry
	tierOf map[string]int
	code   map[string]*compiledCode
}

func (c *ruleCompiler) operand(operand operandDoc, pointer string) (argument, argType, error) {
	arg := argument{
		from: operand.from, column: operand.name, index: c.index[operand.name], tier: 0, field: "", hasField: false,
		value: nil,
	}

	switch operand.from {
	case fromColumn, fromAfter:
		return arg, plainType(c.scope.resource.columns[operand.name]), nil
	case fromFact:
		return c.factOperand(operand, arg, pointer)
	case fromNow:
		return arg, plainType(&valueType{kind: scalarType, scalar: scalarTimestamp, nullable: false, fields: nil}), nil
	case fromSubject:
		// An unbounded service has no subject
		subject := &valueType{kind: scalarType, scalar: c.scope.doc.subject, nullable: true, fields: nil}

		return arg, plainType(subject), nil
	case fromLiteral:
	}

	return literalArgument(operand)
}

func (c *ruleCompiler) factOperand(operand operandDoc, arg argument, pointer string) (argument, argType, error) {
	typ, _ := c.scope.factType(operand.name)
	arg.tier = c.tierOf[operand.name]

	if !operand.hasField {
		return arg, plainType(typ), nil
	}

	if typ.kind != recordType {
		return arg, argType{}, meaningError(pointer+"/field", "fact %s is %s, not a record", operand.name, typ.name())
	}

	field, ok := typ.fields[operand.field]
	if !ok {
		return arg, argType{}, meaningError(pointer+"/field", "fact %s has no field %q", operand.name, operand.field)
	}

	arg.field, arg.hasField = operand.field, true
	// A null record has every field null
	fieldType := *field
	fieldType.nullable = field.nullable || typ.nullable

	return arg, plainType(&fieldType), nil
}

func literalArgument(operand operandDoc) (argument, argType, error) {
	arg := argument{
		from: fromLiteral, column: "", index: 0, tier: 0, field: "", hasField: false, value: operand.literal,
	}

	if operand.isSet {
		elements, _ := operand.literal.([]any)
		element := scalarString

		if len(elements) > 0 {
			if _, ok := elements[0].(int64); ok {
				element = scalarInteger
			}
		}

		arg.value = newValueSet(elements)
		typ := &valueType{kind: setType, scalar: element, nullable: false, fields: nil}

		return arg, argType{typ: typ, numberLiteral: false, emptySet: len(elements) == 0}, nil
	}

	scalar := scalarBoolean

	switch operand.literal.(type) {
	case string:
		scalar = scalarString
	case int64:
		scalar = scalarInteger
	default:
	}

	typ := &valueType{kind: scalarType, scalar: scalar, nullable: false, fields: nil}

	return arg, argType{typ: typ, numberLiteral: scalar == scalarInteger, emptySet: false}, nil
}

// condition compiles a condition, type-checking every comparison (SPEC.md section 3, "Typing").
func (c *ruleCompiler) condition(condition *conditionDoc, path string) (*node, error) {
	out := &node{op: opConst, parts: nil, compare: "", args: nil, value: condition.value, tier: 0, code: nil}

	switch condition.op {
	case keyAnd, keyOr, keyNot:
		out.op = map[string]nodeOp{keyAnd: opAnd, keyOr: opOr, keyNot: opNot}[condition.op]

		for index, part := range condition.parts {
			compiled, err := c.condition(part, partPath(condition, path, index))
			if err != nil {
				return nil, err
			}

			out.parts = append(out.parts, compiled)
		}
	case keyConst:
	case keyIsNull:
		return c.isNull(condition, path+"/isNull")
	case keyVisible:
		out.op, out.tier = opVisible, c.tierOf[visibleName(condition.view, condition.via)]
	case keyCode:
		out.op, out.code = opCode, c.code[condition.code]
	default:
		return c.comparison(condition, path+"/"+condition.op)
	}

	return out, nil
}

func (c *ruleCompiler) isNull(condition *conditionDoc, pointer string) (*node, error) {
	arg, typ, err := c.operand(condition.operands[0], pointer)
	if err != nil {
		return nil, err
	}

	if !typ.typ.nullable {
		return nil, meaningError(pointer, "is %s, which can't be null", typ.describe())
	}

	return &node{op: opIsNull, parts: nil, compare: "", args: []argument{arg}, value: false, tier: 0, code: nil}, nil
}

func (c *ruleCompiler) comparison(condition *conditionDoc, pointer string) (*node, error) {
	left, leftType, err := c.operand(condition.operands[0], pointer+"/0")
	if err != nil {
		return nil, err
	}

	right, rightType, err := c.operand(condition.operands[1], pointer+"/1")
	if err != nil {
		return nil, err
	}

	if leftType.typ.kind == recordType {
		return nil, meaningError(pointer+"/0", "a record can only be tested with isNull; read one of its fields instead")
	}

	if rightType.typ.kind == recordType {
		return nil, meaningError(pointer+"/1", "a record can only be tested with isNull; read one of its fields instead")
	}

	out := &node{
		op: opCompare, parts: nil, compare: condition.op, args: []argument{left, right}, value: false, tier: 0,
		code: nil,
	}

	switch condition.op {
	case keyIn:
		out.op = opIn

		return out, checkIn(leftType, rightType, pointer)
	case keyIntersects:
		out.op = opIntersects

		return out, checkIntersects(leftType, rightType, pointer)
	default:
		return out, checkCompare(condition.op, leftType, rightType, pointer)
	}
}

func checkIn(left, right argType, pointer string) error {
	if left.typ.kind != scalarType || right.typ.kind != setType {
		return meaningError(pointer, "tests a scalar in a set, not %s in %s", left.describe(), right.describe())
	}

	if !right.emptySet && left.typ.scalar != right.typ.scalar {
		return meaningError(pointer, "tests %s in %s", left.describe(), right.describe())
	}

	return nil
}

func checkIntersects(left, right argType, pointer string) error {
	if left.typ.kind != setType || right.typ.kind != setType {
		return meaningError(pointer, "intersects two sets, not %s and %s", left.describe(), right.describe())
	}

	if !left.emptySet && !right.emptySet && left.typ.scalar != right.typ.scalar {
		return meaningError(pointer, "intersects %s with %s", left.describe(), right.describe())
	}

	return nil
}

func checkCompare(op string, left, right argType, pointer string) error {
	shared := sharedScalar(left, right)
	if op == keyEq || op == keyNe {
		if shared == "" {
			return meaningError(pointer, "compares %s with %s", left.describe(), right.describe())
		}

		return nil
	}

	if shared != scalarInteger && shared != scalarTimestamp {
		return meaningError(pointer, "orders only integers or timestamps, not %s and %s", left.describe(),
			right.describe())
	}

	return nil
}

// sharedScalar is the scalar type two operands compare as, or "" when they don't: a number literal is an integer, and
// compares with timestamps too.
func sharedScalar(left, right argType) string {
	if left.typ.kind != scalarType || right.typ.kind != scalarType {
		return ""
	}

	if (left.numberLiteral && right.typ.scalar == scalarTimestamp) ||
		(right.numberLiteral && left.typ.scalar == scalarTimestamp) {
		return scalarTimestamp
	}

	if left.typ.scalar == right.typ.scalar {
		return left.typ.scalar
	}

	return ""
}

// directColumns appends the columns a condition reads itself (not through facts), each once, depth first.
func directColumns(condition *node, out *orderedSet) {
	switch condition.op {
	case opAnd, opOr, opNot:
		for _, part := range condition.parts {
			directColumns(part, out)
		}
	case opCode:
		for _, column := range condition.code.columns {
			out.add(column)
		}
	case opConst, opCompare, opIn, opIntersects, opIsNull, opVisible:
		for _, arg := range condition.args {
			if arg.from == fromColumn || arg.from == fromAfter {
				out.add(arg.column)
			}
		}
	}
}

func hasCode(condition *node) bool {
	if condition.op == opCode {
		return true
	}

	return slices.ContainsFunc(condition.parts, hasCode)
}

// compile compiles one rule from where it sits and what it reads (SPEC.md section 5: its tier, columns and whether
// it is copy-safe).
func (c *ruleCompiler) compile(site *ruleSite, reads refs) (*compiledRule, error) {
	condition, err := c.condition(site.rule.condition, site.path+"/condition")
	if err != nil {
		return nil, err
	}

	tiers := make([]int, 0, len(reads))
	for ref := range reads {
		tiers = append(tiers, c.tierOf[ref])
	}

	slices.Sort(tiers)

	columns := newOrderedSet()
	directColumns(condition, columns)
	direct := slices.Clone(columns.items)

	for _, tier := range tiers {
		for _, column := range c.tiers[tier-1].columns() {
			columns.add(column)
		}
	}

	code := hasCode(condition)
	immutable := c.scope.draft.immutable
	copySafe := !code && !slices.ContainsFunc(direct, func(column string) bool { return !immutable[column] }) &&
		!slices.ContainsFunc(tiers, func(tier int) bool { return !c.copySafeTier(tier) })

	return &compiledRule{
		kind: site.kind, name: site.rule.name, reason: site.rule.reason, hasReason: site.rule.hasReason,
		condition: condition, tiers: tiers, tier: lastOr(tiers), columns: columns.items, copySafe: copySafe,
		code: code, doc: site.rule, path: site.path,
	}, nil
}

// copySafeTier reports whether a fact read through a tier gives the same answer on a stale copy: a viewer fact, a row
// fact keyed by immutable columns, or a delegation (not to the row itself) via immutable columns.
func (c *ruleCompiler) copySafeTier(tier int) bool {
	entry := c.tiers[tier-1]
	if entry.kind == TierViewer {
		return true
	}

	immutable := c.scope.draft.immutable

	if slices.ContainsFunc(entry.columns(), func(column string) bool { return !immutable[column] }) {
		return false
	}

	return !entry.self
}

func lastOr(tiers []int) int {
	if len(tiers) == 0 {
		return 0
	}

	return tiers[len(tiers)-1]
}

// orderedSet is a list of distinct strings in the order first added.
type orderedSet struct {
	items []string
	seen  map[string]bool
}

func newOrderedSet() *orderedSet {
	return &orderedSet{items: []string{}, seen: map[string]bool{}}
}

func (s *orderedSet) add(item string) {
	if !s.seen[item] {
		s.seen[item] = true
		s.items = append(s.items, item)
	}
}
