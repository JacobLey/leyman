package lamassu

import "slices"

// Partial evaluation of conditions (SPEC.md sections 4 and 6).

// cause is why a value is unknown for good, as a bit: the bits are in code-unit order of the causes' names.
type cause uint8

const (
	causeMissingSource cause = 1 << iota
	causeNull
	causeOutsideScope
)

// names lists the causes in code-unit order.
func (c cause) names() []Cause {
	names := []Cause{}

	if c&causeMissingSource != 0 {
		names = append(names, CauseMissingSource)
	}

	if c&causeNull != 0 {
		names = append(names, CauseNull)
	}

	if c&causeOutsideScope != 0 {
		names = append(names, CauseOutsideScope)
	}

	return names
}

type valueKind uint8

const (
	valueFalse valueKind = iota
	valueTrue
	valueUnknown
	valueWaiting
)

// partial is a condition's value given the facts available so far: true, false, unknown for good (with its causes and
// the tiers of the facts without a source it read), or waiting on the tiers in deps.
type partial struct {
	kind    valueKind
	causes  cause
	missing []int
	deps    []int
}

func boolean(value bool) partial {
	if value {
		return partial{kind: valueTrue, causes: 0, missing: nil, deps: nil}
	}

	return partial{kind: valueFalse, causes: 0, missing: nil, deps: nil}
}

func unknownOf(causes cause, missing ...int) partial {
	return partial{kind: valueUnknown, causes: causes, missing: missing, deps: nil}
}

func waitingOn(deps ...int) partial {
	return partial{kind: valueWaiting, causes: 0, missing: nil, deps: deps}
}

// mergeUnknown combines unknown values: every cause and every missing tier.
func mergeUnknown(values []partial) partial {
	merged := unknownOf(0)
	for _, value := range values {
		merged.causes |= value.causes
		merged.missing = append(merged.missing, value.missing...)
	}

	return merged
}

func (p partial) waitsOn(tier int) bool {
	return p.kind == valueWaiting && slices.Contains(p.deps, tier)
}

// factState is what an evaluation can read of a tier for a row.
type factState uint8

const (
	// factPending is a tier that hasn't come, or not loaded the fact for the row yet.
	factPending factState = iota
	factLoaded
	factUnknown
)

// fact is a tier's value for a row: the fact as loaded, as rules read it and as the loader returned it (a delegation's
// is a boolean), or unknown for good.
type fact struct {
	state   factState
	value   any
	raw     any
	unknown partial
}

// env is what a condition can read for one row.
type env struct {
	row    map[string]any
	rawRow map[string]any
	// after are the columns after an update, for the rules of an update that see the change.
	after   map[string]any
	context RuleContext
	fact    func(tier int) fact
	// onCode is called as each code rule starts running, so the gate can audit it.
	onCode func(code *compiledCode)
}

// reading is an operand's value, or why there is none yet.
type reading struct {
	value   any
	partial *partial
}

func (e *env) readFact(arg argument) reading {
	loaded := e.fact(arg.tier)
	if loaded.state == factPending {
		waiting := waitingOn(arg.tier)

		return reading{value: nil, partial: &waiting}
	}

	if loaded.state == factUnknown {
		return reading{value: nil, partial: &loaded.unknown}
	}

	record, isRecord := loaded.value.(map[string]any)
	if !arg.hasField || !isRecord {
		// A null record has every field null
		return reading{value: loaded.value, partial: nil}
	}

	return reading{value: record[arg.field], partial: nil}
}

func (e *env) read(arg argument) reading {
	switch arg.from {
	case fromColumn:
		return reading{value: e.row[arg.column], partial: nil}
	case fromAfter:
		return reading{value: e.after[arg.column], partial: nil}
	case fromLiteral:
		return reading{value: arg.value, partial: nil}
	case fromNow:
		return reading{value: e.context.Now, partial: nil}
	case fromSubject:
		return reading{value: e.context.Subject, partial: nil}
	case fromFact:
	}

	return e.readFact(arg)
}

// readPair reads two operands (SPEC.md section 6). A null operand makes the comparison unknown whatever the other is,
// so it decides before anything the other waits on. An operand unknown for good waits for the other, so the causes
// are always those of both. With neither, it returns ok and both values.
func (e *env) readPair(left, right argument) (any, any, partial, bool) {
	pair := []reading{e.read(left), e.read(right)}

	isNull, unknowns, deps := classify(pair)
	if isNull || (len(unknowns) > 0 && len(deps) == 0) {
		if isNull {
			unknowns = append(unknowns, unknownOf(causeNull))
		}

		return nil, nil, mergeUnknown(unknowns), false
	}

	if len(deps) > 0 {
		return nil, nil, waitingOn(deps...), false
	}

	return pair[0].value, pair[1].value, boolean(false), true
}

// classify sorts the operands of a comparison: whether one is null, those unknown, and the tiers the others wait on.
func classify(pair []reading) (bool, []partial, []int) {
	isNull := false
	unknowns := []partial{}
	deps := []int{}

	for _, side := range pair {
		switch {
		case side.partial == nil:
			isNull = isNull || side.value == nil
		case side.partial.kind == valueUnknown:
			unknowns = append(unknowns, *side.partial)
		default:
			deps = append(deps, side.partial.deps...)
		}
	}

	return isNull, unknowns, deps
}

// compare compares two values of one scalar type: only integers and timestamps (int64s) are ordered.
func compare(operator string, left, right any) bool {
	if operator == keyEq {
		return left == right
	}

	if operator == keyNe {
		return left != right
	}

	leftNumber, _ := left.(int64)
	rightNumber, _ := right.(int64)

	switch operator {
	case "lt":
		return leftNumber < rightNumber
	case "le":
		return leftNumber <= rightNumber
	case "gt":
		return leftNumber > rightNumber
	default:
		return leftNumber >= rightNumber
	}
}

func (e *env) runCode(code *compiledCode) (partial, error) {
	facts := map[string]any{}
	deps := []int{}
	unknowns := []partial{}

	for _, declared := range code.facts {
		loaded := e.fact(declared.tier)

		switch loaded.state {
		case factPending:
			deps = append(deps, declared.tier)
		case factUnknown:
			unknowns = append(unknowns, loaded.unknown)
		case factLoaded:
			facts[declared.name] = loaded.raw
		}
	}

	// A fact without a source can never be given to the implementation, so the rule is unknown at once
	if len(unknowns) > 0 {
		return mergeUnknown(unknowns), nil
	}

	if len(deps) > 0 {
		return waitingOn(deps...), nil
	}

	row := map[string]any{}
	for _, column := range code.columns {
		row[column] = e.rawRow[column]
	}

	e.onCode(code)

	result, err := code.implementation(row, facts, e.context)
	if err != nil {
		return boolean(false), err
	}

	return boolean(result), nil
}

// junction combines the parts of an `and` or an `or` as Kleene's logic does: a part of the deciding value (true for
// an `or`, false for an `and`) decides it at once; otherwise it waits on every part still waiting, then is unknown if
// any part is, and else the other value.
func (e *env) junction(parts []*node, isOr bool) (partial, error) {
	deps := []int{}
	unknowns := []partial{}

	for _, part := range parts {
		value, err := e.evaluate(part)
		if err != nil {
			return boolean(false), err
		}

		switch value.kind {
		case valueWaiting:
			deps = append(deps, value.deps...)
		case valueUnknown:
			unknowns = append(unknowns, value)
		case valueTrue, valueFalse:
			if (value.kind == valueTrue) == isOr {
				return value, nil
			}
		}
	}

	if len(deps) > 0 {
		return waitingOn(deps...), nil
	}

	if len(unknowns) > 0 {
		return mergeUnknown(unknowns), nil
	}

	return boolean(!isOr), nil
}

func intersects(left, right valueSet) bool {
	for element := range left {
		if _, ok := right[element]; ok {
			return true
		}
	}

	return false
}

// evaluate evaluates a condition with the facts available so far (SPEC.md sections 4 and 6). It fails only with the
// error a code rule returned.
func (e *env) evaluate(condition *node) (partial, error) {
	switch condition.op {
	case opConst:
		return boolean(condition.value), nil
	case opNot:
		return e.not(condition.parts[0])
	case opIsNull:
		return e.isNull(condition.args[0]), nil
	case opVisible:
		return e.readVisible(condition.tier), nil
	case opCode:
		return e.runCode(condition.code)
	case opCompare, opIn, opIntersects:
		return e.comparison(condition), nil
	case opAnd, opOr:
	}

	return e.junction(condition.parts, condition.op == opOr)
}

// not negates a boolean, and keeps unknown and waiting.
func (e *env) not(part *node) (partial, error) {
	value, err := e.evaluate(part)
	if value.kind == valueTrue || value.kind == valueFalse {
		value = boolean(value.kind == valueFalse)
	}

	return value, err
}

func (e *env) isNull(arg argument) partial {
	value := e.read(arg)
	if value.partial != nil {
		return *value.partial
	}

	return boolean(value.value == nil)
}

func (e *env) readVisible(tier int) partial {
	loaded := e.fact(tier)
	if loaded.state == factPending {
		return waitingOn(tier)
	}

	if loaded.state == factUnknown {
		return loaded.unknown
	}

	held, _ := loaded.value.(bool)

	return boolean(held)
}

func (e *env) comparison(condition *node) partial {
	left, right, unknown, ok := e.readPair(condition.args[0], condition.args[1])
	if !ok {
		return unknown
	}

	if condition.op == opCompare {
		return boolean(compare(condition.compare, left, right))
	}

	set, _ := right.(valueSet)
	if condition.op == opIn {
		_, found := set[left]

		return boolean(found)
	}

	leftSet, _ := left.(valueSet)

	return boolean(intersects(leftSet, set))
}
