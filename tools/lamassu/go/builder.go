package lamassu

import "reflect"

// The rule builder writes a policy document (SPEC.md section 2, and section 14 for writes) from Go values, so rules
// live in Go beside their code rules and a rule of the wrong shape doesn't compile. It mirrors the TypeScript builder's
// vocabulary (tools/lamassu/ts/src/lib/builder.ts). It checks nothing itself: BuildPolicy writes the document as
// given, and DefinePolicy checks it like any other, so a builder value that compiles but means nothing fails there,
// closed. A field left at its zero value writes that value's document (an empty list or object, or null for a missing
// condition, fact type, group or after), never a default.

// ValueType is a column's, field's or fact's type, as a policy document writes it: one of the Type constants,
// optionally made nullable.
type ValueType string

// The value types of SPEC.md section 2. Nullable adds the "?".
const (
	TypeString     ValueType = scalarString
	TypeInteger    ValueType = scalarInteger
	TypeBoolean    ValueType = scalarBoolean
	TypeTimestamp  ValueType = scalarTimestamp
	TypeStringSet  ValueType = "set<string>"
	TypeIntegerSet ValueType = "set<integer>"
)

// Nullable is the type with null added: "string" becomes "string?".
func (t ValueType) Nullable() ValueType {
	return t + "?"
}

func (t ValueType) factType() any {
	return string(t)
}

// FactType is a fact's type: a ValueType, or a RecordType.
type FactType interface {
	factType() any
}

// RecordType is a record fact's type: named fields, and whether the record as a whole may be null.
type RecordType struct {
	Fields   map[string]ValueType
	Nullable bool
}

func (r RecordType) factType() any {
	return map[string]any{keyFields: mapOf(r.Fields, valueTypeNode), keyNullable: r.Nullable}
}

// Operand is a value a condition compares: a column, a fact, the time, the subject or a literal. Only this package's
// functions make one, so a condition can't stand where an operand goes.
type Operand struct {
	node any
}

// Condition is a rule's boolean expression. Only this package's functions make one, so an operand can't stand where
// a condition goes. The zero Condition writes null, which DefinePolicy rejects.
type Condition struct {
	node any
}

// Col is a column of the row being decided.
func Col(column string) Operand {
	return Operand{node: map[string]any{keyColumn: column}}
}

// After is a column of the row as a write leaves it (SPEC.md section 14).
func After(column string) Operand {
	return Operand{node: map[string]any{keyAfter: column}}
}

// Fact is a viewer fact or a row fact, by name.
func Fact(name string) Operand {
	return Operand{node: map[string]any{keyFact: name}}
}

// FactField is one field of a record fact. The TypeScript builder names it field; in Go, Field is the typed layer's
// patch field.
func FactField(fact, field string) Operand {
	return Operand{node: map[string]any{keyFact: fact, keyField: field}}
}

// Now is the gate's time.
func Now() Operand {
	return Operand{node: map[string]any{keyContext: contextNow}}
}

// Subject is the principal's subject: the user, or the user a service or agent acts for.
func Subject() Operand {
	return Operand{node: map[string]any{keyContext: contextSubject}}
}

// LiteralValue is what a literal holds: a string, an integer or a boolean, or a set of strings or of integers.
type LiteralValue interface {
	string | bool | int | int64 | []string | []int | []int64
}

// Literal is a constant value. The TypeScript builder takes one bare where an operand goes; Go needs it named.
func Literal[T LiteralValue](value T) Operand {
	return Operand{node: map[string]any{keyLiteral: literalNode(value)}}
}

// literalNode writes a literal's value: a slice becomes the []any a decoded document holds.
func literalNode(value any) any {
	switch typed := value.(type) {
	case []string:
		return listOf(typed, plain[string])
	case []int:
		return listOf(typed, plain[int])
	case []int64:
		return listOf(typed, plain[int64])
	}

	return value
}

// Eq holds when both values are equal (SPEC.md section 3 for null).
func Eq(a, b Operand) Condition {
	return pairCondition(keyEq, a, b)
}

// Ne holds when the values differ.
func Ne(a, b Operand) Condition {
	return pairCondition(keyNe, a, b)
}

// Lt holds when a is less than b.
func Lt(a, b Operand) Condition {
	return pairCondition(keyLt, a, b)
}

// Le holds when a is at most b.
func Le(a, b Operand) Condition {
	return pairCondition(keyLe, a, b)
}

// Gt holds when a is greater than b.
func Gt(a, b Operand) Condition {
	return pairCondition(keyGt, a, b)
}

// Ge holds when a is at least b.
func Ge(a, b Operand) Condition {
	return pairCondition(keyGe, a, b)
}

// In holds when the element is in the set.
func In(element, set Operand) Condition {
	return pairCondition(keyIn, element, set)
}

// Intersects holds when the sets share an element.
func Intersects(a, b Operand) Condition {
	return pairCondition(keyIntersects, a, b)
}

// Is holds when a boolean is true: Eq(value, Literal(true)), as the TypeScript builder's is writes it.
func Is(value Operand) Condition {
	return Eq(value, Literal(true))
}

func pairCondition(key string, a, b Operand) Condition {
	return Condition{node: map[string]any{key: []any{a.node, b.node}}}
}

// IsNull holds when the value is null.
func IsNull(value Operand) Condition {
	return Condition{node: map[string]any{keyIsNull: value.node}}
}

// And holds when every part does.
func And(parts ...Condition) Condition {
	return Condition{node: map[string]any{keyAnd: listOf(parts, conditionNode)}}
}

// Or holds when any part does.
func Or(parts ...Condition) Condition {
	return Condition{node: map[string]any{keyOr: listOf(parts, conditionNode)}}
}

// Not holds when its part doesn't.
func Not(part Condition) Condition {
	return Condition{node: map[string]any{keyNot: part.node}}
}

// Constant always holds, or never does.
func Constant(value bool) Condition {
	return Condition{node: map[string]any{keyConst: value}}
}

// Visible holds when the principal may see a view (a resource's name, ".", the view's name) of the row the via
// columns hold the key of.
func Visible(view string, via ...string) Condition {
	return Condition{node: map[string]any{keyVisible: map[string]any{keyView: view, keyVia: listOf(via, plain[string])}}}
}

// UnsafeCode holds when the resource's code rule of that name does. The rule is declared in ResourceInput.Code, and
// its function is passed to DefinePolicy in CodeRules: the TypeScript builder's unsafeCode takes all three at once.
func UnsafeCode(name string) Condition {
	return Condition{node: map[string]any{keyCode: name}}
}

func conditionNode(condition Condition) any {
	return condition.node
}

// Rule is a named condition in a view's or a write's rule list. An empty Reason is left out.
type Rule struct {
	Name      string
	Condition Condition
	Reason    string
}

func ruleNode(rule Rule) any {
	node := map[string]any{keyName: rule.Name, keyCondition: rule.Condition.node}
	if rule.Reason != "" {
		node[keyReason] = rule.Reason
	}

	return node
}

// PolicyInput is a whole policy: the subject's type ("string" or "integer"), the viewer facts and the resources.
type PolicyInput struct {
	Subject   ValueType
	Facts     []FactInput
	Resources map[string]ResourceInput
}

// FactInput is a viewer fact: a fact about the principal.
type FactInput struct {
	Name string
	Type FactType
}

// ResourceInput is a resource: its key, columns, row facts, code rule declarations and views, and how its rows are
// written, if they are.
type ResourceInput struct {
	Key []string
	// Columns are the resource's columns and their types.
	Columns map[string]ValueType
	// Immutable columns never change once the row exists. The key columns always count.
	Immutable []string
	Facts     []RowFactInput
	Code      []CodeInput
	Views     map[string]ViewInput
	// Writes is nil for a resource that isn't written through the gate.
	Writes *WritesInput
}

// RowFactInput is a row fact: a fact about a row, loaded by the key columns named. An empty Relation is left out.
type RowFactInput struct {
	Name     string
	Key      []string
	Type     FactType
	Relation string
}

// CodeInput declares a code rule: the columns and facts its function reads.
type CodeInput struct {
	Name    string
	Columns []string
	Facts   []string
}

// ViewInput is a view: its columns, its allow and deny rules, and the boundary rules a service acting about a subject uses
// in place of the allow rules.
type ViewInput struct {
	Columns  []string
	Allow    []Rule
	Deny     []Rule
	Boundary []Rule
}

// WritesInput is how a resource's rows are written (SPEC.md section 14).
type WritesInput struct {
	// Target is the view a writer must be allowed to write a row at all.
	Target string
	// References are the rules for each column holding another row's key.
	References map[string]RuleSetInput
	Groups     map[string]Group
	Create     CreateInput
	// Update is the rules every update needs, whatever it changes.
	Update RuleSetInput
	Delete RuleSetInput
	Ops    map[string]OpInput
	// Upsert is nil for a resource without upserts.
	Upsert *UpsertInput
}

// RuleSetInput is a write's rules: it is allowed when an allow rule holds and no deny rule does. So the zero
// RuleSetInput allows nothing: a resource that leaves Update or Delete out denies every update or every delete.
type RuleSetInput struct {
	Allow []Rule
	Deny  []Rule
}

// Group is a field group: columns an update changes together, with a RuleGroup, a TransitionGroup or a MoveGroup's
// rules.
type Group interface {
	groupNode() map[string]any
}

// RuleGroup is a group whose changes need its rules.
type RuleGroup struct {
	Columns []string
	Rules   RuleSetInput
}

func (g RuleGroup) groupNode() map[string]any {
	return map[string]any{keyColumns: listOf(g.Columns, plain[string]), keyRules: ruleSetNode(g.Rules)}
}

// MoveGroup is a group whose changes need its leave rules on the row as it was and its enter rules on the row as it
// will be.
type MoveGroup struct {
	Columns []string
	Leave   RuleSetInput
	Enter   RuleSetInput
}

func (g MoveGroup) groupNode() map[string]any {
	return map[string]any{
		keyColumns: listOf(g.Columns, plain[string]),
		keyLeave:   ruleSetNode(g.Leave),
		keyEnter:   ruleSetNode(g.Enter),
	}
}

// Scalar is a value a transition moves a column from or to.
type Scalar interface {
	string | bool | int | int64
}

// TransitionGroup is a group over one column whose changes need the rules of the transition from its old value to its
// new one.
type TransitionGroup[T Scalar] struct {
	Columns     []string
	Transitions []Transition[T]
}

func (g TransitionGroup[T]) groupNode() map[string]any {
	return map[string]any{keyColumns: listOf(g.Columns, plain[string]), keyTransitions: listOf(g.Transitions, transitionNode[T])}
}

// Transition is one change a TransitionGroup allows, and its rules. From and To are both always written, so a field
// left out is its zero value: Transition[bool]{To: true} is the change from false to true.
type Transition[T Scalar] struct {
	From  T
	To    T
	Rules RuleSetInput
}

func transitionNode[T Scalar](transition Transition[T]) any {
	return map[string]any{keyFrom: transition.From, keyTo: transition.To, keyRules: ruleSetNode(transition.Rules)}
}

// CreateInput is a create's rules and what must hold once the row is written.
type CreateInput struct {
	Rules RuleSetInput
	After AfterInput
}

// OpInput is a named update: the groups it may change and what must hold once the row is written.
type OpInput struct {
	Groups []string
	After  AfterInput
}

// UpsertInput names the key column, a reference, whose rules an upsert checks before it says whether the row exists.
type UpsertInput struct {
	ScopedBy string
}

// AfterInput is what must hold once a row is written: KeepsVisible, or MayLoseVisibility.
type AfterInput interface {
	afterNode() map[string]any
}

// KeepsVisible is a view the writer must still be allowed once the row is written.
type KeepsVisible string

func (m KeepsVisible) afterNode() map[string]any {
	return map[string]any{keyKeepsVisible: string(m)}
}

// MayLoseVisibility is the reason the writer may lose sight of the row it writes.
type MayLoseVisibility string

func (m MayLoseVisibility) afterNode() map[string]any {
	return map[string]any{keyMayLoseVisibility: string(m)}
}

// BuildPolicy writes the policy document for DefinePolicy, which checks it. The document is plain data
// (map[string]any, []any and JSON's scalars), the same values ParsePolicy decodes, so it can also be written out as JSON.
func BuildPolicy(policy PolicyInput) map[string]any {
	return map[string]any{
		keyLamassu:   SpecVersion,
		keySubject:   string(policy.Subject),
		keyFacts:     listOf(policy.Facts, viewerFactNode),
		keyResources: mapOf(policy.Resources, resourceNode),
	}
}

func viewerFactNode(fact FactInput) any {
	return map[string]any{keyName: fact.Name, keyType: factTypeNode(fact.Type)}
}

func resourceNode(resource ResourceInput) any {
	node := map[string]any{
		keyKey:       listOf(resource.Key, plain[string]),
		keyColumns:   mapOf(resource.Columns, valueTypeNode),
		keyImmutable: listOf(resource.Immutable, plain[string]),
		keyFacts:     listOf(resource.Facts, rowFactNode),
		keyCode:      listOf(resource.Code, codeNode),
		keyViews:     mapOf(resource.Views, viewNode),
	}
	if resource.Writes != nil {
		node[keyWrites] = writesNode(*resource.Writes)
	}

	return node
}

func rowFactNode(fact RowFactInput) any {
	node := map[string]any{
		keyName: fact.Name,
		keyKey:  listOf(fact.Key, plain[string]),
		keyType: factTypeNode(fact.Type),
	}
	if fact.Relation != "" {
		node[keyRelation] = fact.Relation
	}

	return node
}

func codeNode(code CodeInput) any {
	return map[string]any{
		keyName:    code.Name,
		keyColumns: listOf(code.Columns, plain[string]),
		keyFacts:   listOf(code.Facts, plain[string]),
	}
}

func viewNode(view ViewInput) any {
	return map[string]any{
		keyColumns:  listOf(view.Columns, plain[string]),
		keyAllow:    listOf(view.Allow, ruleNode),
		keyDeny:     listOf(view.Deny, ruleNode),
		keyBoundary: listOf(view.Boundary, ruleNode),
	}
}

func writesNode(writes WritesInput) map[string]any {
	node := map[string]any{
		keyTarget:     writes.Target,
		keyReferences: mapOf(writes.References, ruleSetNode),
		keyGroups:     mapOf(writes.Groups, groupNode),
		keyCreate:     map[string]any{keyRules: ruleSetNode(writes.Create.Rules), keyAfter: afterNode(writes.Create.After)},
		keyUpdate:     ruleSetNode(writes.Update),
		keyDelete:     ruleSetNode(writes.Delete),
		keyOps:        mapOf(writes.Ops, opNode),
	}
	if writes.Upsert != nil {
		node[keyUpsert] = map[string]any{keyScopedBy: writes.Upsert.ScopedBy}
	}

	return node
}

func ruleSetNode(set RuleSetInput) any {
	return map[string]any{keyAllow: listOf(set.Allow, ruleNode), keyDeny: listOf(set.Deny, ruleNode)}
}

func opNode(op OpInput) any {
	return map[string]any{keyGroups: listOf(op.Groups, plain[string]), keyAfter: afterNode(op.After)}
}

// factTypeNode, groupNode and afterNode write null for a nil interface, or a nil pointer in one, which DefinePolicy
// rejects.
func factTypeNode(factType FactType) any {
	if isNil(factType) {
		return nil
	}

	return factType.factType()
}

func groupNode(group Group) any {
	if isNil(group) {
		return nil
	}

	return group.groupNode()
}

func afterNode(after AfterInput) any {
	if isNil(after) {
		return nil
	}

	return after.afterNode()
}

// isNil is a nil interface, or one holding a nil pointer, whose value methods would panic.
func isNil(value any) bool {
	if value == nil {
		return true
	}

	pointer := reflect.ValueOf(value)

	return pointer.Kind() == reflect.Pointer && pointer.IsNil()
}

func valueTypeNode(valueType ValueType) any {
	return string(valueType)
}

func plain[T any](value T) any {
	return value
}

// listOf writes a list as a document's array, empty (not null) for a nil slice.
func listOf[T any](list []T, node func(T) any) []any {
	out := make([]any, 0, len(list))
	for _, item := range list {
		out = append(out, node(item))
	}

	return out
}

// mapOf writes a map as a document's object, empty (not null) for a nil map.
func mapOf[T any](values map[string]T, node func(T) any) map[string]any {
	out := make(map[string]any, len(values))
	for name, value := range values {
		out[name] = node(value)
	}

	return out
}
