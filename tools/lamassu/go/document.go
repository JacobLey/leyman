package lamassu

import (
	"regexp"
	"slices"
	"strconv"
	"unicode/utf8"
)

// The policy document, as the shape check reads it from plain data (SPEC.md section 2). Object members are kept by
// name, and every walk over them goes in code-unit order.

// The keys of a policy document's objects (SPEC.md section 2).
const (
	keyAnd               = "and"
	keyOr                = "or"
	keyNot               = "not"
	keyConst             = "const"
	keyIsNull            = "isNull"
	keyVisible           = "visible"
	keyCode              = "code"
	keyName              = "name"
	keyColumns           = "columns"
	keyRules             = "rules"
	keyCreate            = "create"
	keyDelete            = "delete"
	keyKey               = "key"
	keyUpdate            = "update"
	keyUpsert            = "upsert"
	keyViews             = "views"
	keyOptional          = "optional"
	keyFacts             = "facts"
	keyAfter             = "after"
	keyAllow             = "allow"
	keyDeny              = "deny"
	keyBoundary          = "boundary"
	keyIn                = "in"
	keyIntersects        = "intersects"
	keyEq                = "eq"
	keyNe                = "ne"
	keyTransitions       = "transitions"
	keyLeave             = "leave"
	keyEnter             = "enter"
	keyFields            = "fields"
	keyNullable          = "nullable"
	keyType              = "type"
	keyRelation          = "relation"
	keyView              = "view"
	keyVia               = "via"
	keyLiteral           = "literal"
	keyColumn            = "column"
	keyFact              = "fact"
	keyField             = "field"
	keyContext           = "context"
	keyGroups            = "groups"
	keyKeepsVisible      = "keepsVisible"
	keyMayLoseVisibility = "mayLoseVisibility"
	keyCondition         = "condition"
	keyReason            = "reason"
	keyKind              = "kind"
	// relationKeyAndSubject is a relation matched on the fact's key and the subject.
	relationKeyAndSubject = "keyAndSubject"
	keyScope              = "scope"
	keyLt                 = "lt"
	keyLe                 = "le"
	keyGt                 = "gt"
	keyGe                 = "ge"
	keyFrom               = "from"
	keyTo                 = "to"
	keyLamassu            = "lamassu"
	keySubject            = "subject"
	keyResources          = "resources"
	keyImmutable          = "immutable"
	keyWrites             = "writes"
	keyTarget             = "target"
	keyReferences         = "references"
	keyOps                = "ops"
	keyScopedBy           = "scopedBy"
	contextNow            = "now"
	contextSubject        = "subject"
)

type typeKind int

const (
	scalarType typeKind = iota
	setType
	recordType
)

// valueType is a column's, field's or fact's type.
type valueType struct {
	kind typeKind
	// scalar is the scalar's name, or a set's element: string, integer, boolean or timestamp.
	scalar   string
	nullable bool
	// fields are a record's, by name.
	fields map[string]*valueType
}

// name writes the type as policy documents do, for messages.
func (t *valueType) name() string {
	suffix := ""
	if t.nullable {
		suffix = "?"
	}

	if t.kind == setType {
		return "set<" + t.scalar + ">" + suffix
	}

	if t.kind == recordType {
		return "record" + suffix
	}

	return t.scalar + suffix
}

// relational reports whether a fact of this type may be read from a relation: a set that isn't nullable, a nullable
// record, or a boolean that isn't nullable (SPEC.md section 1).
func (t *valueType) relational() bool {
	if t.kind == recordType {
		return t.nullable
	}

	return !t.nullable && (t.kind == setType || t.scalar == scalarBoolean)
}

const (
	scalarString    = "string"
	scalarInteger   = "integer"
	scalarBoolean   = "boolean"
	scalarTimestamp = "timestamp"
)

type operandFrom int

const (
	fromColumn operandFrom = iota
	fromAfter
	fromFact
	fromNow
	fromSubject
	fromLiteral
)

type operandDoc struct {
	from operandFrom
	// name is the column or fact read.
	name     string
	field    string
	hasField bool
	// literal is a literal's value: a string, bool or int64, or a set literal's elements (strings or int64s).
	literal any
	// isSet marks a set literal, whose elements are in literal.
	isSet bool
}

type conditionDoc struct {
	// op is the condition's key: and, or, not, const, a comparison, isNull, visible or code.
	op    string
	parts []*conditionDoc
	// value is a const's.
	value bool
	// operands are a comparison's two, or isNull's one.
	operands []operandDoc
	// view and via are a delegation's.
	view string
	via  []string
	// code names a code rule.
	code string
}

type ruleDoc struct {
	name      string
	condition *conditionDoc
	reason    string
	hasReason bool
}

type viewDoc struct {
	columns  []string
	allow    []ruleDoc
	deny     []ruleDoc
	boundary []ruleDoc
}

type factDoc struct {
	name string
	// key is a row fact's key columns.
	key      []string
	typ      *valueType
	relation string
}

type codeDoc struct {
	name    string
	columns []string
	facts   []string
}

type ruleSetDoc struct {
	allow []ruleDoc
	deny  []ruleDoc
}

type afterDoc struct {
	keepsVisible      string
	mayLoseVisibility string
}

type transitionDoc struct {
	from  any
	to    any
	rules ruleSetDoc
}

type groupKind int

const (
	plainGroup groupKind = iota
	transitionGroup
	moveGroup
)

type groupDoc struct {
	kind        groupKind
	columns     []string
	rules       ruleSetDoc
	transitions []transitionDoc
	leave       ruleSetDoc
	enter       ruleSetDoc
}

type opDoc struct {
	groups []string
	after  afterDoc
}

type writesDoc struct {
	target     string
	references map[string]ruleSetDoc
	groups     map[string]*groupDoc
	create     ruleSetDoc
	createAt   afterDoc
	update     ruleSetDoc
	remove     ruleSetDoc
	ops        map[string]*opDoc
	scopedBy   string
}

type resourceDoc struct {
	key       []string
	columns   map[string]*valueType
	immutable []string
	facts     []factDoc
	code      []codeDoc
	views     map[string]*viewDoc
	writes    *writesDoc
}

type policyDoc struct {
	subject   string
	facts     []factDoc
	resources map[string]*resourceDoc
}

var (
	namePattern   = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*$`)
	viewIDPattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$`)
)

// shapeChecker checks a document's shape (SPEC.md section 3, stage 1), stopping at the first error: each object
// before its contents (a missing key in the order section 2 lists them, then a key it may not have in code-unit
// order), then its values in the order section 2 lists the keys, arrays in index order, and an object of names all its
// names before any value.
type shapeChecker struct {
	err *Error
}

func (c *shapeChecker) failf(path, format string, args ...any) {
	if c.err == nil {
		c.err = shapeError(path, format, args...)
	}
}

func (c *shapeChecker) failed() bool {
	return c.err != nil
}

// object checks value is an object with every required key and no key outside required and optional.
func (c *shapeChecker) object(value any, path string, required, optional []string) map[string]any {
	if c.failed() {
		return nil
	}

	object, ok := value.(map[string]any)
	if !ok {
		c.failf(path, "must be an object")

		return nil
	}

	for _, key := range required {
		if _, ok := object[key]; !ok {
			c.failf(path, "must have %q", key)

			return nil
		}
	}

	for _, key := range sortedKeys(object) {
		if !slices.Contains(required, key) && !slices.Contains(optional, key) {
			c.failf(path, "may not have %q", key)

			return nil
		}
	}

	return object
}

func (c *shapeChecker) array(value any, path string) []any {
	if c.failed() {
		return nil
	}

	array, ok := value.([]any)
	if !ok {
		c.failf(path, "must be an array")
	}

	return array
}

func (c *shapeChecker) name(value any, path string) string {
	if c.failed() {
		return ""
	}

	name, ok := value.(string)
	if !ok || !namePattern.MatchString(name) {
		c.failf(path, "must be a name: an ASCII letter, then letters, digits or _")
	}

	return name
}

// names checks a list of distinct names, holding at least one when required.
func (c *shapeChecker) names(value any, path string, required bool) []string {
	items := c.array(value, path)
	if c.failed() {
		return nil
	}

	if required && len(items) == 0 {
		c.failf(path, "must hold at least one name")

		return nil
	}

	out := make([]string, 0, len(items))

	for index, item := range items {
		name := c.name(item, path+"/"+strconv.Itoa(index))
		if c.failed() {
			return nil
		}

		if slices.Contains(out, name) {
			c.failf(path, "holds %q twice", name)

			return nil
		}

		out = append(out, name)
	}

	return out
}

// nameMap checks an object of names, each a name at its member's path, in code-unit order.
func (c *shapeChecker) nameMap(value any, path string) (map[string]any, []string) {
	if c.failed() {
		return nil, nil
	}

	object, ok := value.(map[string]any)
	if !ok {
		c.failf(path, "must be an object")

		return nil, nil
	}

	keys := sortedKeys(object)
	for _, key := range keys {
		c.name(key, path+"/"+pointerToken(key))
	}

	return object, keys
}

func (c *shapeChecker) valueType(value any, path string) *valueType {
	if c.failed() {
		return nil
	}

	name, _ := value.(string)

	typ := parseValueType(name)
	if typ == nil {
		c.failf(path, "must be one of %s", valueTypeList)
	}

	return typ
}

const valueTypeList = "string, integer, boolean, timestamp, set<string> and set<integer>, each optionally with ?"

// parseValueType reads a column or field type name, or returns nil for a name that isn't one.
func parseValueType(name string) *valueType {
	base, nullable := name, false
	if len(name) > 0 && name[len(name)-1] == '?' {
		base, nullable = name[:len(name)-1], true
	}

	switch base {
	case scalarString, scalarInteger, scalarBoolean, scalarTimestamp:
		return &valueType{kind: scalarType, scalar: base, nullable: nullable, fields: nil}
	case "set<string>":
		return &valueType{kind: setType, scalar: scalarString, nullable: nullable, fields: nil}
	case "set<integer>":
		return &valueType{kind: setType, scalar: scalarInteger, nullable: nullable, fields: nil}
	default:
		return nil
	}
}

func (c *shapeChecker) factType(value any, path string) *valueType {
	if _, ok := value.(string); ok {
		return c.valueType(value, path)
	}

	record := c.object(value, path, []string{keyFields, keyNullable}, nil)
	fields, names := c.nameMap(record[keyFields], path+"/fields")
	typ := &valueType{kind: recordType, scalar: "", nullable: false, fields: map[string]*valueType{}}

	for _, name := range names {
		typ.fields[name] = c.valueType(fields[name], path+"/fields/"+name)
	}

	if c.failed() {
		return nil
	}

	nullable, ok := record[keyNullable].(bool)
	if !ok {
		c.failf(path+"/nullable", "must be a boolean")
	}

	typ.nullable = nullable

	return typ
}

// literal checks a literal: a string, a safe integer, a boolean, or an array of strings or of safe integers.
func (c *shapeChecker) literal(value any, path string) operandDoc {
	out := operandDoc{from: fromLiteral, name: "", field: "", hasField: false, literal: nil, isSet: false}

	switch literal := value.(type) {
	case string:
		c.wellFormed(literal, path)

		out.literal = literal
	case bool:
		out.literal = literal
	case []any:
		out.isSet = true
		out.literal = c.setLiteral(literal, path)
	default:
		integer, ok := safeInteger(value)
		if !ok {
			c.failf(path, "must be a string, a safe integer, a boolean, or an array of strings or of safe integers")
		}

		out.literal = integer
	}

	return out
}

// wellFormed fails a string that isn't well-formed Unicode (SPEC.md section 2, "Strings"): in Go, one that isn't valid
// UTF-8, which is what ParsePolicy makes of a lone surrogate escape.
func (c *shapeChecker) wellFormed(text, path string) {
	if !utf8.ValidString(text) {
		c.failf(path, "must be a well-formed string: no lone surrogate, nor an invalid UTF-8 byte")
	}
}

// setLiteral reads a set literal's elements, all strings or all safe integers, or fails at the literal as a whole.
func (c *shapeChecker) setLiteral(items []any, path string) []any {
	elements := make([]any, 0, len(items))
	strings, integers := 0, 0

	for index, item := range items {
		if text, ok := item.(string); ok {
			strings++

			c.wellFormed(text, path+"/"+strconv.Itoa(index))

			elements = append(elements, text)
		} else if integer, ok := safeInteger(item); ok {
			integers++

			elements = append(elements, integer)
		}
	}

	if strings != len(items) && integers != len(items) {
		c.failf(path, "must be an array of strings or an array of safe integers")
	}

	return elements
}

func (c *shapeChecker) operand(value any, path string) operandDoc {
	out := operandDoc{from: fromColumn, name: "", field: "", hasField: false, literal: nil, isSet: false}

	object, isObject := value.(map[string]any)

	switch {
	case !isObject:
		c.failf(path, "must be an object")
	case has(object, keyColumn):
		out.name = c.name(c.object(object, path, []string{keyColumn}, nil)[keyColumn], path+"/column")
	case has(object, keyAfter):
		out.from = fromAfter
		out.name = c.name(c.object(object, path, []string{keyAfter}, nil)[keyAfter], path+"/after")
	case has(object, keyFact):
		return c.factOperand(object, path)
	case has(object, keyContext):
		out.from = c.context(c.object(object, path, []string{keyContext}, nil)[keyContext], path+"/context")
	case has(object, keyLiteral):
		return c.literal(c.object(object, path, []string{keyLiteral}, nil)[keyLiteral], path+"/literal")
	default:
		c.failf(path, `must have one of "column", "after", "fact", "context" or "literal"`)
	}

	return out
}

func (c *shapeChecker) factOperand(object map[string]any, path string) operandDoc {
	ref := c.object(object, path, []string{keyFact}, []string{keyField})
	out := operandDoc{
		from: fromFact, name: c.name(ref[keyFact], path+"/fact"), field: "", hasField: false,
		literal: nil, isSet: false,
	}

	if field, ok := ref[keyField]; ok {
		out.field, out.hasField = c.name(field, path+"/field"), true
	}

	return out
}

func (c *shapeChecker) context(value any, path string) operandFrom {
	if value == contextSubject {
		return fromSubject
	}

	if value != contextNow {
		c.failf(path, `must be "now" or "subject"`)
	}

	return fromNow
}

func has(object map[string]any, key string) bool {
	_, ok := object[key]

	return ok
}

// operators are the keys a condition may have, each alone.
var operators = []string{ //nolint:gochecknoglobals // Never changed
	keyAnd, keyCode, keyConst, keyEq, keyGe, keyGt, keyIn, keyIntersects, keyIsNull, keyLe, keyLt, keyNe, keyNot, keyOr, keyVisible,
}

func (c *shapeChecker) condition(value any, path string) *conditionDoc {
	if c.failed() {
		return nil
	}

	object, isObject := value.(map[string]any)
	if !isObject {
		c.failf(path, "must be an object")

		return nil
	}

	keys := sortedKeys(object)
	if len(keys) != 1 || !slices.Contains(operators, keys[0]) {
		c.failf(path, "must have exactly one of and, or, not, const, eq, ne, lt, le, gt, ge, in, intersects, "+
			"isNull, visible or code")

		return nil
	}

	return c.operator(keys[0], object[keys[0]], path+"/"+keys[0])
}

// operator checks the argument of a condition's one key.
func (c *shapeChecker) operator(op string, argument any, pointer string) *conditionDoc {
	out := &conditionDoc{op: op, parts: nil, value: false, operands: nil, view: "", via: nil, code: ""}

	switch op {
	case keyAnd, keyOr:
		out.parts = c.junction(argument, pointer)
	case keyNot:
		out.parts = []*conditionDoc{c.condition(argument, pointer)}
	case keyConst:
		value, ok := argument.(bool)
		if !ok {
			c.failf(pointer, "must be a boolean")
		}

		out.value = value
	case keyIsNull:
		out.operands = []operandDoc{c.operand(argument, pointer)}
	case keyCode:
		out.code = c.name(argument, pointer)
	case keyVisible:
		out.view, out.via = c.visible(argument, pointer)
	default:
		out.operands = c.pair(argument, pointer)
	}

	return out
}

func (c *shapeChecker) junction(argument any, pointer string) []*conditionDoc {
	items := c.array(argument, pointer)
	if !c.failed() && len(items) == 0 {
		c.failf(pointer, "must hold at least 1 condition")
	}

	parts := make([]*conditionDoc, 0, len(items))
	for index, item := range items {
		parts = append(parts, c.condition(item, pointer+"/"+strconv.Itoa(index)))
	}

	return parts
}

func (c *shapeChecker) visible(argument any, pointer string) (string, []string) {
	target := c.object(argument, pointer, []string{keyView, keyVia}, nil)
	if c.failed() {
		return "", nil
	}

	view, ok := target[keyView].(string)
	if !ok || !viewIDPattern.MatchString(view) {
		c.failf(pointer+"/view", "must be a view id: resource.view")
	}

	return view, c.names(target[keyVia], pointer+"/via", true)
}

func (c *shapeChecker) pair(argument any, pointer string) []operandDoc {
	items := c.array(argument, pointer)
	if c.failed() {
		return nil
	}

	if len(items) != 2 { //nolint:mnd // A comparison has two operands
		c.failf(pointer, "must hold exactly 2 operands")

		return nil
	}

	left := c.operand(items[0], pointer+"/0")

	return []operandDoc{left, c.operand(items[1], pointer+"/1")}
}

func (c *shapeChecker) rule(value any, path string) ruleDoc {
	doc := c.object(value, path, []string{keyName, keyCondition}, []string{keyReason})
	out := ruleDoc{name: c.name(doc[keyName], path+"/name"), condition: nil, reason: "", hasReason: false}
	out.condition = c.condition(doc[keyCondition], path+"/condition")

	if reason, ok := doc[keyReason]; ok && !c.failed() {
		text, ok := reason.(string)
		if !ok || isBlank(text) {
			c.failf(path+"/reason", "must be a non-blank string")
		}

		c.wellFormed(text, path+"/reason")

		out.reason, out.hasReason = text, true
	}

	return out
}

func (c *shapeChecker) rules(value any, path string) []ruleDoc {
	items := c.array(value, path)

	out := make([]ruleDoc, 0, len(items))
	for index, item := range items {
		out = append(out, c.rule(item, path+"/"+strconv.Itoa(index)))
	}

	return out
}

func (c *shapeChecker) ruleSet(value any, path string) ruleSetDoc {
	doc := c.object(value, path, []string{keyAllow, keyDeny}, nil)
	allow := c.rules(doc[keyAllow], path+"/allow")

	return ruleSetDoc{allow: allow, deny: c.rules(doc[keyDeny], path+"/deny")}
}

func (c *shapeChecker) after(value any, path string) afterDoc {
	if object, ok := value.(map[string]any); ok && has(object, keyMayLoseVisibility) {
		reason := c.object(value, path, []string{keyMayLoseVisibility}, nil)[keyMayLoseVisibility]

		text, ok := reason.(string)
		if (!ok || isBlank(text)) && !c.failed() {
			c.failf(path+"/mayLoseVisibility", "must be a non-blank string: why the writer may lose sight of the row")
		}

		c.wellFormed(text, path+"/mayLoseVisibility")

		return afterDoc{keepsVisible: "", mayLoseVisibility: text}
	}

	keepsVisible := c.name(c.object(value, path, []string{keyKeepsVisible}, nil)[keyKeepsVisible], path+"/keepsVisible")

	return afterDoc{keepsVisible: keepsVisible, mayLoseVisibility: ""}
}

// scalarLiteral reads a transition's end: a string, a safe integer or a boolean.
func (c *shapeChecker) scalarLiteral(value any, path string) any {
	switch literal := value.(type) {
	case string:
		c.wellFormed(literal, path)

		return value
	case bool:
		return value
	default:
		integer, ok := safeInteger(value)
		if !ok {
			c.failf(path, "must be a string, a safe integer or a boolean")
		}

		return integer
	}
}

func (c *shapeChecker) group(value any, path string) *groupDoc {
	out := &groupDoc{
		kind: plainGroup, columns: nil, rules: ruleSetDoc{allow: nil, deny: nil}, transitions: nil,
		leave: ruleSetDoc{allow: nil, deny: nil}, enter: ruleSetDoc{allow: nil, deny: nil},
	}

	object, _ := value.(map[string]any)

	switch {
	case has(object, keyTransitions):
		out.kind = transitionGroup
		doc := c.object(value, path, []string{keyColumns, keyTransitions}, nil)
		out.columns = c.names(doc[keyColumns], path+"/columns", true)
		out.transitions = c.transitions(doc[keyTransitions], path+"/transitions")
	case has(object, keyLeave) || has(object, keyEnter):
		out.kind = moveGroup
		doc := c.object(value, path, []string{keyColumns, keyLeave, keyEnter}, nil)
		out.columns = c.names(doc[keyColumns], path+"/columns", true)
		out.leave = c.ruleSet(doc[keyLeave], path+"/leave")
		out.enter = c.ruleSet(doc[keyEnter], path+"/enter")
	default:
		doc := c.object(value, path, []string{keyColumns, keyRules}, nil)
		out.columns = c.names(doc[keyColumns], path+"/columns", true)
		out.rules = c.ruleSet(doc[keyRules], path+"/rules")
	}

	return out
}

func (c *shapeChecker) transitions(value any, path string) []transitionDoc {
	items := c.array(value, path)
	if !c.failed() && len(items) == 0 {
		c.failf(path, "must hold at least 1 transition")
	}

	out := make([]transitionDoc, 0, len(items))

	for index, item := range items {
		pointer := path + "/" + strconv.Itoa(index)
		doc := c.object(item, pointer, []string{keyFrom, keyTo, keyRules}, nil)

		if c.failed() {
			return nil
		}

		from := c.scalarLiteral(doc[keyFrom], pointer+"/from")
		to := c.scalarLiteral(doc[keyTo], pointer+"/to")
		out = append(out, transitionDoc{from: from, to: to, rules: c.ruleSet(doc[keyRules], pointer+"/rules")})
	}

	return out
}

func (c *shapeChecker) writes(value any, path string) *writesDoc {
	doc := c.object(value, path,
		[]string{keyTarget, keyReferences, keyGroups, keyCreate, keyUpdate, keyDelete, keyOps}, []string{keyUpsert})
	out := &writesDoc{
		target: c.name(doc[keyTarget], path+"/target"), references: map[string]ruleSetDoc{},
		groups: map[string]*groupDoc{}, create: ruleSetDoc{allow: nil, deny: nil},
		createAt: afterDoc{keepsVisible: "", mayLoseVisibility: ""}, update: ruleSetDoc{allow: nil, deny: nil},
		remove: ruleSetDoc{allow: nil, deny: nil}, ops: map[string]*opDoc{}, scopedBy: "",
	}

	references, names := c.nameMap(doc[keyReferences], path+"/references")
	for _, name := range names {
		out.references[name] = c.ruleSet(references[name], path+"/references/"+name)
	}

	groups, names := c.nameMap(doc[keyGroups], path+"/groups")
	for _, name := range names {
		out.groups[name] = c.group(groups[name], path+"/groups/"+name)
	}

	create := c.object(doc[keyCreate], path+"/create", []string{keyRules, keyAfter}, nil)
	out.create = c.ruleSet(create[keyRules], path+"/create/rules")
	out.createAt = c.after(create[keyAfter], path+"/create/after")
	out.update = c.ruleSet(doc[keyUpdate], path+"/update")
	out.remove = c.ruleSet(doc[keyDelete], path+"/delete")

	ops, names := c.nameMap(doc[keyOps], path+"/ops")
	for _, name := range names {
		pointer := path + "/ops/" + name
		op := c.object(ops[name], pointer, []string{keyGroups, keyAfter}, nil)
		groups := c.names(op[keyGroups], pointer+"/groups", true)
		out.ops[name] = &opDoc{groups: groups, after: c.after(op[keyAfter], pointer+"/after")}
	}

	if upsert, ok := doc[keyUpsert]; ok {
		scopedBy := c.object(upsert, path+"/upsert", []string{keyScopedBy}, nil)[keyScopedBy]
		out.scopedBy = c.name(scopedBy, path+"/upsert/scopedBy")
	}

	return out
}

func (c *shapeChecker) rowFacts(value any, path string) []factDoc {
	items := c.array(value, path)
	out := make([]factDoc, 0, len(items))

	for index, item := range items {
		pointer := path + "/" + strconv.Itoa(index)
		doc := c.object(item, pointer, []string{keyName, keyKey, keyType}, []string{keyRelation})
		fact := factDoc{name: c.name(doc[keyName], pointer+"/name"), key: nil, typ: nil, relation: ""}
		fact.key = c.names(doc[keyKey], pointer+"/key", true)
		fact.typ = c.factType(doc[keyType], pointer+"/type")

		if relation, ok := doc[keyRelation]; ok && !c.failed() {
			fact.relation, _ = relation.(string)
			if fact.relation != keyKey && fact.relation != relationKeyAndSubject {
				c.failf(pointer+"/relation", `must be "key" or "keyAndSubject"`)
			}
		}

		out = append(out, fact)
	}

	return out
}

func (c *shapeChecker) codeRules(value any, path string) []codeDoc {
	items := c.array(value, path)
	out := make([]codeDoc, 0, len(items))

	for index, item := range items {
		pointer := path + "/" + strconv.Itoa(index)
		doc := c.object(item, pointer, []string{keyName, keyColumns, keyFacts}, nil)
		code := codeDoc{name: c.name(doc[keyName], pointer+"/name"), columns: nil, facts: nil}
		code.columns = c.names(doc[keyColumns], pointer+"/columns", false)
		code.facts = c.names(doc[keyFacts], pointer+"/facts", false)
		out = append(out, code)
	}

	return out
}

func (c *shapeChecker) resource(value any, path string) *resourceDoc {
	doc := c.object(value, path, []string{keyKey, keyColumns, keyImmutable, keyFacts, keyCode, keyViews}, []string{keyWrites})
	out := &resourceDoc{
		key: c.names(doc[keyKey], path+"/key", true), columns: map[string]*valueType{}, immutable: nil, facts: nil,
		code: nil, views: map[string]*viewDoc{}, writes: nil,
	}

	columns, names := c.nameMap(doc[keyColumns], path+"/columns")
	for _, name := range names {
		out.columns[name] = c.valueType(columns[name], path+"/columns/"+name)
	}

	out.immutable = c.names(doc[keyImmutable], path+"/immutable", false)
	out.facts = c.rowFacts(doc[keyFacts], path+"/facts")
	out.code = c.codeRules(doc[keyCode], path+"/code")

	views, names := c.nameMap(doc[keyViews], path+"/views")
	for _, name := range names {
		pointer := path + "/views/" + name
		view := c.object(views[name], pointer, []string{keyColumns, keyAllow, keyDeny, keyBoundary}, nil)
		columns := c.names(view[keyColumns], pointer+"/columns", true)
		allow := c.rules(view[keyAllow], pointer+"/allow")
		deny := c.rules(view[keyDeny], pointer+"/deny")
		out.views[name] = &viewDoc{columns: columns, allow: allow, deny: deny, boundary: c.rules(view[keyBoundary], pointer+"/boundary")}
	}

	if writes, ok := doc[keyWrites]; ok {
		out.writes = c.writes(writes, path+"/writes")
	}

	return out
}

// checkShape checks a document has the shape SPEC.md section 2 describes, and nothing more: names, types and
// references are checked by the analyzer afterwards.
func checkShape(value any) (*policyDoc, error) {
	checker := &shapeChecker{err: nil}
	doc := checker.object(value, "", []string{keyLamassu, keySubject, keyFacts, keyResources}, nil)

	if !checker.failed() && doc[keyLamassu] != SpecVersion {
		checker.failf("/lamassu", "must be %q, the version of SPEC.md this implementation follows", SpecVersion)
	}

	subject, _ := doc[keySubject].(string)
	if !checker.failed() && subject != scalarString && subject != scalarInteger {
		checker.failf("/subject", `must be "string" or "integer"`)
	}

	out := &policyDoc{subject: subject, facts: nil, resources: map[string]*resourceDoc{}}

	for index, item := range checker.array(doc[keyFacts], "/facts") {
		pointer := "/facts/" + strconv.Itoa(index)
		fact := checker.object(item, pointer, []string{keyName, keyType}, nil)
		name := checker.name(fact[keyName], pointer+"/name")
		out.facts = append(out.facts, factDoc{name: name, key: nil, relation: "", typ: checker.factType(fact[keyType], pointer+"/type")})
	}

	resources, names := checker.nameMap(doc[keyResources], "/resources")
	for _, name := range names {
		out.resources[name] = checker.resource(resources[name], "/resources/"+name)
	}

	if checker.failed() {
		return nil, checker.err
	}

	return out, nil
}
