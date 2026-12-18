package lamassu

import (
	"maps"
	"slices"
	"strconv"
	"strings"
)

// Translating scopes to Postgres SQL (SPEC.md section 13). The translator writes SQL and its values; it runs nothing,
// so it works with database/sql, pgx or sqlc alike.

// PostgresRelation is where a relational row fact is read from: a table matched to the resource's rows on the fact's
// key columns, and for a `keyAndSubject` fact on the subject too.
type PostgresRelation struct {
	// Schema is the table's schema, or "" for the search path.
	Schema string
	Table  string
	// Key is the relation's column holding each of the fact's key columns: every one, and only those.
	Key map[string]string
	// Subject is the column holding the subject: required for a `keyAndSubject` fact, and only for one.
	Subject string
	// Element is the column holding the set's elements: required for a set fact, and only for one.
	Element string
	// Fields is, for a record fact, the column of each field. A field not listed is the column of the same name.
	Fields map[string]string
	// Timestamptz names the record fact's `timestamp` fields whose columns store a time, as
	// [PostgresResource.Timestamptz] does a resource's columns.
	Timestamptz []string
}

// PostgresResource is where a resource's rows are: its table, the column holding each of its columns (a column not
// listed is the column of the same name), and the relation of each relational row fact its scopes read.
type PostgresResource struct {
	// Schema is the table's schema, or "" for the search path.
	Schema  string
	Table   string
	Columns map[string]string
	// Timestamptz names the resource's `timestamp` columns stored as a Postgres time (`timestamptz`, or `timestamp`)
	// rather than as epoch milliseconds. The gate reads such a time as the floor of its epoch milliseconds, and the
	// translator compares it so, rewriting the other side of each comparison rather than the column, so an index on the
	// column still serves it (SPEC.md section 13, "Time columns"). A key column can't be one, since a key is matched
	// with `=`, which would compare the microseconds the gate doesn't read.
	Timestamptz []string
	Facts       map[string]PostgresRelation
}

// PostgresBindings are where each resource of a policy is, by name. Only the resources a translated scope reads need
// one.
type PostgresBindings map[string]PostgresResource

// PostgresQuery is a parameterized query or fragment. No value is cast: Postgres infers each parameter's type from
// what it is compared with. A string is text, an integer an int64, a timestamp its epoch milliseconds as an int64, a
// boolean a bool, and a set a []string or []int64.
type PostgresQuery struct {
	// Text is the SQL, with `$n` placeholders numbered in the order they appear.
	Text string
	// Values are the placeholders' values, in order.
	Values []any
	// Strings are the SQL around the placeholders, one more than Values, for a query builder that numbers its own
	// parameters, which can't re-split Text on `$n` safely, since `$` is a legal character in a Postgres identifier.
	Strings []string
}

// PostgresShape is how a test against the rows of a subquery that doesn't read the outer row is written. The shapes
// select the same rows; Postgres plans them differently.
type PostgresShape string

const (
	// PostgresShapeIn writes `x IN (SELECT ...)`.
	PostgresShapeIn PostgresShape = "in"
	// PostgresShapeAny writes `x = ANY(ARRAY(SELECT ...))`.
	PostgresShapeAny PostgresShape = "any"
)

// WhereOptions are a [PostgresTranslator.Where] fragment's.
type WhereOptions struct {
	// Alias is the table's alias in the query around the fragment, a lowercase identifier: "" is "t".
	Alias string
	// FirstParameter is the first placeholder's number, so the fragment can follow parameters of its own query: 0 is
	// 1.
	FirstParameter int
	// Shape is how a test against an uncorrelated subquery is written: "" is [PostgresShapeIn].
	Shape PostgresShape
}

// PageQueryOptions are a [PostgresTranslator.Page] query's.
type PageQueryOptions struct {
	// Limit is the most rows the page holds: a positive integer.
	Limit int
	// After holds the position of the last row of the page before, the key's columns and then the order's (it may
	// hold other columns, which aren't read, so the row itself serves), or is nil for the first page.
	After map[string]any
	// Order is the page's order, then the key ascending, checked as [Gate.Page] checks it against the scope's views;
	// nil is key order. A descending key is []PageOrder{{Column: "id", Direction: Desc}}.
	Order []PageOrder
}

// PostgresTranslator turns scopes of one policy into Postgres SQL. Each method selects the same rows: every row the
// gate allows, and exactly those when the scope is exact. Columns are compared as Postgres compares them, so compared
// string columns need a deterministic collation (SPEC.md section 13). A `timestamp` column holds epoch milliseconds as
// a `bigint`, or is bound as `timestamptz` and compared as the floor of its epoch milliseconds.
//
// It expects a scope from [Gate.Scope] for the same policy. It checks the scope's resource, relations and delegations
// against the bindings, and that each filter has the shape SPEC.md section 12 gives its op (a usage error naming the
// filter otherwise, since a scope's fields are exported and one built by hand can hold anything), but writes the rest
// (columns, values) as given. Selecting from a scope built by hand is safe for what callers see, since a scope only
// narrows the candidates and the gate still decides every row; it just selects other rows.
type PostgresTranslator struct {
	policy   *Policy
	bindings PostgresBindings
}

// sqlTrue and sqlFalse are SQL's booleans.
const (
	sqlTrue  = "TRUE"
	sqlFalse = "FALSE"
)

// fence marks a placeholder while a query is written, around the index of its value. A name can't hold a NUL
// (bindings refuse one, and policy names are identifiers), so a fence can't occur in the SQL around it.
const fence = "\x00"

// NewPostgresTranslator checks bindings against a policy, and returns a translator of its scopes. It is a usage error
// when a binding names what the policy doesn't have, misses a column it needs, or names a column it doesn't read.
func NewPostgresTranslator(policy *Policy, bindings PostgresBindings) (*PostgresTranslator, error) {
	if policy == nil {
		return nil, usageError("policy is required")
	}

	copied := PostgresBindings{}

	for _, name := range sortedKeys(bindings) {
		binding := bindings[name]
		if err := checkResourceBinding(policy, name, binding); err != nil {
			return nil, err
		}

		copied[name] = copyResourceBinding(binding)
	}

	return &PostgresTranslator{policy: policy, bindings: copied}, nil
}

func copyResourceBinding(binding PostgresResource) PostgresResource {
	facts := map[string]PostgresRelation{}

	for name, relation := range binding.Facts {
		relation.Key, relation.Fields = copyMap(relation.Key), copyMap(relation.Fields)
		relation.Timestamptz = slices.Clone(relation.Timestamptz)
		facts[name] = relation
	}

	binding.Columns, binding.Facts = copyMap(binding.Columns), facts
	binding.Timestamptz = slices.Clone(binding.Timestamptz)

	return binding
}

func copyMap(names map[string]string) map[string]string {
	out := map[string]string{}
	maps.Copy(out, names)

	return out
}

func isName(value string) bool {
	return value != "" && !strings.Contains(value, fence)
}

func checkTable(path, schema, table string) error {
	if !isName(table) {
		return usageError("%s.Table must be a table name", path)
	}

	if schema != "" && !isName(schema) {
		return usageError("%s.Schema must be a schema name", path)
	}

	return nil
}

// checkColumns checks a map from the policy's names to columns: each name allowed, each column a name, and every
// allowed name mapped when it must be complete.
func checkColumns(path string, names map[string]string, allowed []string, isComplete bool) error {
	for _, name := range sortedKeys(names) {
		if !slices.Contains(allowed, name) {
			return usageError("%s names %s, which it can't map", path, jsonText(name))
		}

		if !isName(names[name]) {
			return usageError("%s.%s must be a column name", path, name)
		}
	}

	for _, name := range allowed {
		if _, ok := names[name]; isComplete && !ok {
			return usageError("%s must name a column for %s", path, jsonText(name))
		}
	}

	return nil
}

// timestamps are the names of a resource's columns or a record's fields that hold a `timestamp`, except those matched
// by key.
func timestamps(types map[string]*valueType, key []string) []string {
	out := []string{}

	for _, name := range sortedKeys(types) {
		if typ := types[name]; typ.kind == scalarType && typ.scalar == scalarTimestamp && !slices.Contains(key, name) {
			out = append(out, name)
		}
	}

	return out
}

// checkTimes checks the names bound as `timestamptz`: each one the binding can map, and a `timestamp` not matched by
// key.
func checkTimes(path string, names, allowed, times []string) error {
	for _, name := range names {
		if !slices.Contains(allowed, name) {
			return usageError("%s names %s, which it can't map", path, jsonText(name))
		}

		if !slices.Contains(times, name) {
			return usageError("%s names %s, which isn't a timestamp, or is a key column", path, jsonText(name))
		}
	}

	return nil
}

func checkResourceBinding(policy *Policy, name string, binding PostgresResource) error {
	path := "bindings." + name

	resource, ok := policy.resources[name]
	if !ok {
		return usageError("%s binds a resource the policy doesn't have", path)
	}

	if err := checkTable(path, binding.Schema, binding.Table); err != nil {
		return err
	}

	if err := checkColumns(path+".Columns", binding.Columns, resource.columnNames, false); err != nil {
		return err
	}

	times := timestamps(resource.columns, resource.key)
	if err := checkTimes(path+".Timestamptz", binding.Timestamptz, resource.columnNames, times); err != nil {
		return err
	}

	for _, factName := range sortedKeys(binding.Facts) {
		fact, ok := resource.rowFacts[factName]
		if !ok {
			return usageError("%s.Facts binds a fact the resource doesn't have", path)
		}

		if err := checkRelation(path+".Facts."+factName, fact, binding.Facts[factName]); err != nil {
			return err
		}
	}

	return nil
}

// checkRelation checks a relational fact's relation: its key columns, and the subject, element and field columns
// exactly when the fact reads them.
func checkRelation(path string, fact *factDoc, relation PostgresRelation) error {
	if fact.relation == "" {
		return usageError("%s binds a fact that declares no relation", path)
	}

	if err := checkTable(path, relation.Schema, relation.Table); err != nil {
		return err
	}

	if err := checkColumns(path+".Key", relation.Key, fact.key, true); err != nil {
		return err
	}

	if err := checkReadColumns(path, fact, relation); err != nil {
		return err
	}

	fields, times := []string{}, []string{}

	if fact.typ.kind == recordType {
		fields, times = sortedKeys(fact.typ.fields), timestamps(fact.typ.fields, nil)
	} else if len(relation.Fields) > 0 {
		return usageError("%s.Fields isn't read for this fact", path)
	}

	if err := checkColumns(path+".Fields", relation.Fields, fields, false); err != nil {
		return err
	}

	return checkTimes(path+".Timestamptz", relation.Timestamptz, fields, times)
}

// checkReadColumns checks a relation names its subject and element columns exactly when the fact reads them.
func checkReadColumns(path string, fact *factDoc, relation PostgresRelation) error {
	used := []struct {
		name   string
		column string
		isUsed bool
	}{
		{"Subject", relation.Subject, fact.relation == relationKeyAndSubject},
		{"Element", relation.Element, fact.typ.kind == setType},
	}

	for _, item := range used {
		if item.isUsed && !isName(item.column) {
			return usageError("%s.%s must be a column name", path, item.name)
		}

		if !item.isUsed && item.column != "" {
			return usageError("%s.%s isn't read for this fact", path, item.name)
		}
	}

	return nil
}

// quote quotes an identifier, so any name is read as written.
func quote(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func tableOf(schema, table string) string {
	if schema == "" {
		return quote(table)
	}

	return quote(schema) + "." + quote(table)
}

func joinSQL(parts []string, separator string) string {
	if len(parts) == 1 {
		return parts[0]
	}

	return "(" + strings.Join(parts, separator) + ")"
}

func andSQL(parts []string) string {
	kept := slices.DeleteFunc(slices.Clone(parts), func(part string) bool { return part == sqlTrue })
	if len(kept) == 0 {
		return sqlTrue
	}

	return joinSQL(kept, " AND ")
}

// isCorrelated is whether a `related` filter's `where` reads the row it is evaluated for, so its subquery is
// correlated.
func isCorrelated(filter Filter) bool {
	if slices.ContainsFunc(filter.Parts, isCorrelated) {
		return true
	}

	return slices.ContainsFunc(filter.Terms, func(term Term) bool { return term.Kind == TermColumn })
}

func sqlComparison(operator FilterOp) string {
	return map[FilterOp]string{
		FilterEq: "=", FilterNe: "<>", FilterLt: "<", FilterLe: "<=", FilterGt: ">", FilterGe: ">=", FilterIntersects: "&&",
	}[operator]
}

// finish numbers a query's fenced placeholders in the order they appear, from first, and orders their values to
// match.
func finish(fenced string, values []any, first int) PostgresQuery {
	parts := strings.Split(fenced, fence)
	out := PostgresQuery{Text: "", Values: []any{}, Strings: []string{}}

	var text strings.Builder

	for index, part := range parts {
		if index%2 == 0 {
			out.Strings = append(out.Strings, part)
			text.WriteString(part)

			continue
		}

		position, _ := strconv.Atoi(part)
		out.Values = append(out.Values, values[position])
		text.WriteString("$" + strconv.Itoa(first+len(out.Values)-1))
	}

	out.Text = text.String()

	return out
}

// Where writes the scope as a boolean expression over the resource's table, to put in a `WHERE` clause.
func (t *PostgresTranslator) Where(scope Scope, options WhereOptions) (PostgresQuery, error) {
	if _, _, err := t.resourceOf(scope); err != nil {
		return PostgresQuery{}, err
	}

	alias := options.Alias
	if alias == "" {
		alias = "t"
	}

	if !isAlias(alias) {
		return PostgresQuery{}, usageError("Alias must be a lowercase identifier")
	}

	first := options.FirstParameter
	if first == 0 {
		first = 1
	}

	if first < 0 {
		return PostgresQuery{}, usageError("FirstParameter must be a positive integer")
	}

	if options.Shape != "" && options.Shape != PostgresShapeIn && options.Shape != PostgresShapeAny {
		return PostgresQuery{}, usageError("Shape must be %q or %q", PostgresShapeIn, PostgresShapeAny)
	}

	query := t.writer(scope, options.Shape == PostgresShapeAny)

	return finish(query.where(alias, scope.Branches), query.values, first), nil
}

// isAlias is a lowercase identifier: `[_a-z][_a-z0-9]*`.
func isAlias(alias string) bool {
	for index, char := range alias {
		isLetter := char == '_' || (char >= 'a' && char <= 'z')
		if !isLetter && (index == 0 || char < '0' || char > '9') {
			return false
		}
	}

	return true
}

// Page writes a page of candidate rows, every column under its policy name, in the order and then by key ascending
// (by key alone without one): one `SELECT` per branch of the scope, each ordered and limited, merged by `UNION` under
// the same order, so each can use its own index. Each of After's position columns must hold a value of its type, as
// the gate reads it (SPEC.md section 13, "Pages").
func (t *PostgresTranslator) Page(scope Scope, options PageQueryOptions) (PostgresQuery, error) {
	resource, binding, err := t.resourceOf(scope)
	if err != nil {
		return PostgresQuery{}, err
	}

	if options.Limit <= 0 {
		return PostgresQuery{}, usageError("Limit must be a positive integer")
	}

	required := make([]*compiledView, len(scope.Views))

	for index, name := range scope.Views {
		view, isKnown := resource.views[name]
		if !isKnown {
			return PostgresQuery{}, usageError("the scope's view %s isn't a view of %s", jsonText(name), resource.name)
		}

		required[index] = view
	}

	order, err := checkOrder(resource, required, options.Order)
	if err != nil {
		return PostgresQuery{}, err
	}

	var after *prepared

	if options.After != nil {
		after, err = prepare(resource, options.After, positionColumns(resource, order),
			func(column, message string) error {
				return usageError("After must hold the position: %s %s", column, message)
			})
		if err != nil {
			return PostgresQuery{}, err
		}
	}

	// The order, then the key columns it doesn't hold, ascending, so no two rows tie
	sorted := order

	for _, column := range resource.key {
		if !slices.ContainsFunc(order, func(entry PageOrder) bool { return entry.Column == column }) {
			sorted = append(sorted, PageOrder{Column: column, Direction: Asc, Nulls: ""})
		}
	}

	query := t.writer(scope, false)
	paging := &pageWriter{
		query: query, resource: resource, binding: binding, after: after, limit: options.Limit, sorted: sorted,
	}

	return finish(paging.write(scope.Branches), query.values, 1), nil
}

// pageWriter writes a page query.
type pageWriter struct {
	query    *queryWriter
	resource *compiledResource
	binding  PostgresResource
	after    *prepared
	limit    int
	// sorted are the columns the page is ordered by: the order's, then the key's it doesn't hold.
	sorted []PageOrder
}

// sortKey is what a column is ordered by, and compared with a position as: a `timestamptz` column as its millisecond,
// the time a position holds, since ordered by its microseconds rows within one millisecond would come in another order
// than their positions, and a page would skip or repeat them (SPEC.md section 13, "Pages"). The three-argument
// `date_trunc` is immutable, so an expression index on it serves the order.
func (p *pageWriter) sortKey(column, sql string) string {
	if slices.Contains(p.binding.Timestamptz, column) {
		return "date_trunc('milliseconds', " + sql + ", 'UTC')"
	}

	return sql
}

// orderBy orders by each sorted column, as sqlOf reads it, saying where a nullable one's nulls go rather than leaning
// on Postgres's default, which differs by direction.
func (p *pageWriter) orderBy(sqlOf func(column string) string) string {
	parts := make([]string, len(p.sorted))

	for index, entry := range p.sorted {
		part := p.sortKey(entry.Column, sqlOf(entry.Column)) + map[Direction]string{Asc: " ASC", Desc: " DESC"}[entry.Direction]
		if entry.Nulls != "" {
			part += map[Nulls]string{NullsFirst: " NULLS FIRST", NullsLast: " NULLS LAST"}[entry.Nulls]
		}

		parts[index] = part
	}

	return "ORDER BY " + strings.Join(parts, ", ")
}

// own is a column of the page's table as it is ordered.
func (p *pageWriter) own(column string) string {
	return p.sortKey(column, columnOf(p.binding, "t", column))
}

// position is a value of the position as its column is compared: a time as `to_timestamp`.
func (p *pageWriter) position(column string) string {
	parameter := p.query.parameter(p.after.values[column])
	if slices.Contains(p.binding.Timestamptz, column) {
		return "to_timestamp(" + parameter + " / 1000.0)"
	}

	return parameter
}

// afterSQL selects the rows strictly after the position: a row comparison when every column goes one way and none is
// nullable, so an index range serves it, and otherwise column by column, `after(i) = beyond(i) OR (same(i) AND
// after(i + 1))`, with nulls where the order puts them (SPEC.md section 13, "Pages").
func (p *pageWriter) afterSQL() string {
	direction := p.sorted[0].Direction
	if !slices.ContainsFunc(p.sorted, func(entry PageOrder) bool {
		return entry.Direction != direction || entry.Nulls != ""
	}) {
		own, values := make([]string, len(p.sorted)), make([]string, len(p.sorted))
		for index, entry := range p.sorted {
			own[index], values[index] = p.own(entry.Column), p.position(entry.Column)
		}

		return joinSQL(own, ", ") + map[Direction]string{Asc: " > ", Desc: " < "}[direction] + joinSQL(values, ", ")
	}

	// From the last column back: after this column's value, or equal to it and after it in the columns that follow
	rest := ""

	for _, entry := range slices.Backward(p.sorted) {
		beyond, same := p.beyond(entry)
		if rest == "" {
			rest = beyond

			continue
		}

		then := "(" + same + " AND " + rest + ")"
		if beyond == sqlFalse {
			rest = then
		} else {
			rest = "(" + beyond + " OR " + then + ")"
		}
	}

	return rest
}

// beyond is when a row is beyond the position in one column, and same when it is level with it there. Nulls are
// level with each other, and come before every value with nulls first, after with nulls last, whatever the direction.
func (p *pageWriter) beyond(entry PageOrder) (string, string) {
	own := p.own(entry.Column)

	if p.after.values[entry.Column] == nil {
		if entry.Nulls == NullsFirst {
			return own + " IS NOT NULL", own + " IS NULL"
		}

		return sqlFalse, own + " IS NULL"
	}

	beyond := own + map[Direction]string{Asc: " > ", Desc: " < "}[entry.Direction] + p.position(entry.Column)
	if entry.Nulls == NullsLast {
		beyond = "(" + beyond + " OR " + own + " IS NULL)"
	}

	return beyond, own + " = " + p.position(entry.Column)
}

func (p *pageWriter) selectBranches(branches []Filter) string {
	conditions := []string{p.query.where("t", branches)}

	if p.after != nil {
		conditions = append(conditions, p.afterSQL())
	}

	columns := slices.SortedFunc(slices.Values(p.resource.columnNames), byCodeUnit)
	selected := make([]string, len(columns))

	for index, column := range columns {
		selected[index] = columnOf(p.binding, "t", column) + " AS " + quote(column)
	}

	return strings.Join([]string{
		"SELECT", strings.Join(selected, ", "), "FROM", tableOf(p.binding.Schema, p.binding.Table), "t WHERE",
		andSQL(conditions), p.orderBy(func(column string) string { return columnOf(p.binding, "t", column) }),
		"LIMIT", p.query.parameter(p.limit),
	}, " ")
}

func (p *pageWriter) write(branches []Filter) string {
	if len(branches) <= 1 {
		return p.selectBranches(branches)
	}

	// One query per branch, each able to use its own index, merged in the same order, by the columns as selected
	selects := make([]string, len(branches))

	for index, branch := range branches {
		selects[index] = "(" + p.selectBranches([]Filter{branch}) + ")"
	}

	columns := slices.SortedFunc(slices.Values(p.resource.columnNames), byCodeUnit)
	for index, column := range columns {
		columns[index] = "t." + quote(column)
	}

	return strings.Join([]string{
		"SELECT", strings.Join(columns, ", "), "FROM (" + strings.Join(selects, " UNION ") + ") AS t",
		p.orderBy(quote), "LIMIT", p.query.parameter(p.limit),
	}, " ")
}

// Count writes the number of rows in the scope, as the column `count` (a bigint).
func (t *PostgresTranslator) Count(scope Scope) (PostgresQuery, error) {
	_, binding, err := t.resourceOf(scope)
	if err != nil {
		return PostgresQuery{}, err
	}

	query := t.writer(scope, true)
	text := `SELECT count(*) AS "count" FROM ` + tableOf(binding.Schema, binding.Table) + " t WHERE " +
		query.where("t", scope.Branches)

	return finish(text, query.values, 1), nil
}

func (t *PostgresTranslator) resourceOf(scope Scope) (*compiledResource, PostgresResource, error) {
	resource, isKnown := t.policy.resources[scope.Resource]
	if !isKnown {
		return nil, PostgresResource{}, usageError("the policy has no resource %s", jsonText(scope.Resource))
	}

	binding, isBound := t.bindings[scope.Resource]
	if !isBound {
		return nil, PostgresResource{}, usageError("bindings has no table for %s", jsonText(scope.Resource))
	}

	for index, branch := range scope.Branches {
		if err := t.checkFilter(scope.Resource, branch, "Branches["+strconv.Itoa(index)+"]", false); err != nil {
			return nil, PostgresResource{}, err
		}
	}

	if err := t.checkFilter(scope.Resource, scope.Filter, "Filter", false); err != nil {
		return nil, PostgresResource{}, err
	}

	return resource, binding, nil
}

// atLeastOne and twoTerms are arities of a filter's parts or terms.
const (
	atLeastOne = -1
	twoTerms   = 2
)

// arityOf is how many parts and terms a filter of an op has, as SPEC.md section 12 writes it, and
// so as the writer reads it; false for an op that isn't one.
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

// checkFilterShape checks a filter's op is known, with the parts and terms it has, and each term is one the writer can
// write there: a `field` or `element` term only in a `related` filter's `where`.
func checkFilterShape(filter Filter, path string, inRelated bool) error {
	parts, terms, isKnown := arityOf(filter.Op)
	if !isKnown {
		return usageError("the scope's %s has op %s, which isn't a filter op", path, jsonText(filter.Op))
	}

	if !arityMatches(parts, len(filter.Parts)) || !arityMatches(terms, len(filter.Terms)) {
		return usageError("the scope's %s, a %s filter, has %d parts and %d terms", path, filter.Op,
			len(filter.Parts), len(filter.Terms))
	}

	for index, term := range filter.Terms {
		if err := checkTerm(term, path+".Terms["+strconv.Itoa(index)+"]", inRelated); err != nil {
			return err
		}
	}

	return nil
}

// checkFilter checks a filter is one the writer can write, so writing it can't fail: its shape (checkFilterShape), a
// `where` where one is read, and the bindings holding every relation and delegated resource it reads. A scope's fields
// are exported, so one built by hand can hold anything; path names the filter in the scope.
func (t *PostgresTranslator) checkFilter(resource string, filter Filter, path string, inRelated bool) error {
	if err := checkFilterShape(filter, path, inRelated); err != nil {
		return err
	}

	for index, part := range filter.Parts {
		if err := t.checkFilter(resource, part, path+".Parts["+strconv.Itoa(index)+"]", inRelated); err != nil {
			return err
		}
	}

	switch filter.Op {
	case FilterRelated, FilterUnrelated:
		return t.checkRelated(resource, filter, path)
	case FilterVisible:
		return t.checkVisible(filter, path)
	case FilterConst, FilterAnd, FilterOr, FilterNot, FilterIsNull, FilterEq, FilterNe, FilterLt, FilterLe, FilterGt,
		FilterGe, FilterIn, FilterIntersects:
	}

	return nil
}

func checkTerm(term Term, path string, inRelated bool) error {
	switch term.Kind {
	case TermColumn, TermValue:
		return nil
	case TermField, TermElement:
		if inRelated {
			return nil
		}

		return usageError("the scope's %s is a %s term outside a related filter's where", path, term.Kind)
	}

	return usageError("the scope's %s has kind %s, which isn't a term kind", path, jsonText(term.Kind))
}

func (t *PostgresTranslator) checkRelated(resource string, filter Filter, path string) error {
	if _, ok := t.bindings[resource].Facts[filter.Fact]; !ok {
		return usageError("bindings.%s.Facts has no relation for %s", resource, jsonText(filter.Fact))
	}

	if filter.Where == nil {
		return usageError("the scope's %s, a %s filter, has no Where", path, filter.Op)
	}

	return t.checkFilter(resource, *filter.Where, path+".Where", true)
}

func (t *PostgresTranslator) checkVisible(filter Filter, path string) error {
	target, _, _ := strings.Cut(filter.View, ".")
	if _, ok := t.bindings[target]; !ok {
		return usageError("bindings has no table for %s", jsonText(target))
	}

	// A bound resource is one of the policy's (NewPostgresTranslator checks)
	if key := t.policy.resources[target].key; len(filter.Via) != len(key) {
		return usageError("the scope's %s, a visible filter, has %d via columns for the %d of %s's key", path,
			len(filter.Via), len(key), target)
	}

	if filter.Where == nil {
		return usageError("the scope's %s, a visible filter, has no Where", path)
	}

	// The target's where reads the target row, not a relation row
	return t.checkFilter(target, *filter.Where, path+".Where", false)
}

func columnOf(binding PostgresResource, alias, column string) string {
	if bound, ok := binding.Columns[column]; ok {
		column = bound
	}

	return alias + "." + quote(column)
}

// matchedColumnOf is a column to match with `=` against another table's key column: a `timestamptz` column as the
// epoch milliseconds the gate reads (their floor), since `=` on the time would compare microseconds (SPEC.md section
// 13, "Time columns").
func matchedColumnOf(binding PostgresResource, alias, column string) string {
	sql := columnOf(binding, alias, column)
	if slices.Contains(binding.Timestamptz, column) {
		return "floor(extract(epoch FROM " + sql + ") * 1000)"
	}

	return sql
}

// queryWriter writes one query: it marks each placeholder for finish, and numbers the aliases of its subqueries in
// order.
type queryWriter struct {
	translator   *PostgresTranslator
	scope        Scope
	isArrayShape bool
	values       []any
	aliases      int
}

func (t *PostgresTranslator) writer(scope Scope, isArrayShape bool) *queryWriter {
	return &queryWriter{translator: t, scope: scope, isArrayShape: isArrayShape, values: nil, aliases: 0}
}

func (q *queryWriter) parameter(value any) string {
	q.values = append(q.values, value)

	return fence + strconv.Itoa(len(q.values)-1) + fence
}

func (q *queryWriter) subqueryAlias(alias string) string {
	q.aliases++

	return alias + "_" + strconv.Itoa(q.aliases)
}

func (q *queryWriter) inSubquery(left, query string) string {
	if q.isArrayShape {
		return left + " = ANY(ARRAY(" + query + "))"
	}

	return left + " IN (" + query + ")"
}

// rowRef is the row a filter is written for: its resource and alias.
type rowRef struct {
	resource string
	alias    string
}

// relatedRef is the relation row a `related` filter's `where` reads, or nil outside one.
type relatedRef struct {
	relation PostgresRelation
	alias    string
}

func (q *queryWriter) where(alias string, branches []Filter) string {
	row := rowRef{resource: q.scope.Resource, alias: alias}
	union := sqlFalse

	if len(branches) > 0 {
		union = q.filter(row, junctionFilter(keyOr, branches), nil)
	}

	return andSQL([]string{union, q.filter(row, q.scope.Filter, nil)})
}

// side is one side of a comparison: a value, written as a parameter only once it is known which (a time's bound or
// the one after it), or SQL, a column that may store a time as `timestamptz`.
type side struct {
	sql     string
	value   any
	isValue bool
	isTime  bool
}

func (q *queryWriter) side(row rowRef, value Term, related *relatedRef) side {
	switch value.Kind {
	case TermColumn:
		binding := q.translator.bindings[row.resource]

		return side{
			sql: columnOf(binding, row.alias, value.Name), value: nil, isValue: false,
			isTime: slices.Contains(binding.Timestamptz, value.Name),
		}
	case TermValue:
		return side{sql: "", value: value.Value, isValue: true, isTime: false}
	case TermField:
		column := value.Name
		if bound, ok := related.relation.Fields[column]; ok {
			column = bound
		}

		return side{
			sql: related.alias + "." + quote(column), value: nil, isValue: false,
			isTime: slices.Contains(related.relation.Timestamptz, value.Name),
		}
	case TermElement:
	}

	return side{sql: related.alias + "." + quote(related.relation.Element), value: nil, isValue: false, isTime: false}
}

func (q *queryWriter) sqlOf(operand side) string {
	if operand.isValue {
		return q.parameter(operand.value)
	}

	return operand.sql
}

func (q *queryWriter) term(row rowRef, value Term, related *relatedRef) string {
	return q.sqlOf(q.side(row, value, related))
}

// swapped is a comparison with its sides swapped.
func swapped(operator FilterOp) FilterOp {
	return map[FilterOp]FilterOp{
		FilterEq: FilterEq, FilterNe: FilterNe, FilterLt: FilterGt, FilterLe: FilterGe, FilterGt: FilterLt, FilterGe: FilterLe,
	}[operator]
}

// timeComparison writes a comparison of a `timestamptz` column with a time in epoch milliseconds (a value, a column of
// them, or another `timestamptz` column, read as its floor) as the gate compares the column's floor, but with the
// other side rewritten to a time, so the column stays bare and its index serves (SPEC.md section 13, "Time columns").
// `floor(t) > m` is `t >= m + 1ms`, `floor(t) <= m` is `t < m + 1ms`, `floor(t) >= m` is `t >= m`, `floor(t) < m` is
// `t < m`, and `=` and `<>` are inside or outside the half-open millisecond `[m, m + 1ms)`. Each keeps SQL's three
// values: a null on either side gives null.
func (q *queryWriter) timeComparison(column string, operator FilterOp, other side) string {
	from := func(isNext bool) string { return column + " >= " + q.timeOf(other, isNext) }
	before := func(isNext bool) string { return column + " < " + q.timeOf(other, isNext) }

	switch operator {
	case FilterGt:
		return from(true)
	case FilterGe:
		return from(false)
	case FilterLt:
		return before(false)
	case FilterLe:
		return before(true)
	case FilterEq:
		return "(" + from(false) + " AND " + before(true) + ")"
	case FilterNe, FilterIn, FilterIntersects, FilterConst, FilterAnd, FilterOr, FilterNot, FilterIsNull, FilterRelated,
		FilterUnrelated, FilterVisible:
	}

	return "(" + before(false) + " OR " + from(true) + ")"
}

// timeOf is the other side of a time comparison as a time: the millisecond it holds, or when isNext the one after it.
func (q *queryWriter) timeOf(other side, isNext bool) string {
	switch {
	case other.isValue:
		value := other.value
		// m + 1 is computed before it is sent: in an int64, so exact past the safe range too. A value that isn't an
		// integer (only in a scope built by hand: the gate's timestamps are) is sent as given
		if milliseconds, ok := safeInteger(value); ok && isNext {
			value = milliseconds + 1
		}

		return "to_timestamp(" + q.parameter(value) + " / 1000.0)"
	case other.isTime && isNext:
		return "(date_trunc('milliseconds', " + other.sql + ", 'UTC') + INTERVAL '1 millisecond')"
	case other.isTime:
		return "date_trunc('milliseconds', " + other.sql + ", 'UTC')"
	case isNext:
		return "to_timestamp((" + other.sql + " + 1) / 1000.0)"
	default:
		return "to_timestamp(" + other.sql + " / 1000.0)"
	}
}

func (q *queryWriter) filter(row rowRef, filter Filter, related *relatedRef) string {
	switch filter.Op {
	case keyConst:
		if filter.Value {
			return sqlTrue
		}

		return sqlFalse
	case keyAnd, keyOr:
		return q.junction(row, filter, related)
	case keyNot:
		return "NOT (" + q.filter(row, filter.Parts[0], related) + ")"
	case keyIsNull:
		return q.term(row, filter.Terms[0], related) + " IS NULL"
	case FilterRelated, FilterUnrelated:
		return q.relation(row, filter.Fact, *filter.Where, filter.Op == FilterRelated)
	case keyVisible:
		return q.visible(row, filter)
	case FilterEq, FilterNe, FilterLt, FilterLe, FilterGt, FilterGe, FilterIn, FilterIntersects:
	}

	return q.comparison(row, filter, related)
}

// comparison writes a comparison of two terms, or `in` or `intersects`.
func (q *queryWriter) comparison(row rowRef, filter Filter, related *relatedRef) string {
	left, right := q.side(row, filter.Terms[0], related), q.side(row, filter.Terms[1], related)
	if filter.Op == keyIn {
		return q.sqlOf(left) + " = ANY(" + q.sqlOf(right) + ")"
	}

	// Only `eq` ... `ge` compare times: no set holds them
	if filter.Op != FilterIntersects && left.isTime {
		return q.timeComparison(left.sql, filter.Op, right)
	}

	if filter.Op != FilterIntersects && right.isTime {
		return q.timeComparison(right.sql, swapped(filter.Op), left)
	}

	return q.sqlOf(left) + " " + sqlComparison(filter.Op) + " " + q.sqlOf(right)
}

func (q *queryWriter) junction(row rowRef, filter Filter, related *relatedRef) string {
	parts := make([]string, len(filter.Parts))

	for index, part := range filter.Parts {
		parts[index] = q.filter(row, part, related)
	}

	if filter.Op == keyAnd {
		return joinSQL(parts, " AND ")
	}

	return joinSQL(parts, " OR ")
}

// relation writes a `related` or `unrelated` filter: a subquery on the fact's relation, matched to the row on the
// fact's key columns, and on the subject for a `keyAndSubject` fact.
func (q *queryWriter) relation(row rowRef, fact string, where Filter, isRelated bool) string {
	binding := q.translator.bindings[row.resource]
	relation := binding.Facts[fact]

	key := q.translator.policy.resources[row.resource].rowFacts[fact].key
	alias := q.subqueryAlias(row.alias)
	from := tableOf(relation.Schema, relation.Table) + " " + alias
	conditions := []string{}

	if relation.Subject != "" {
		conditions = append(conditions, alias+"."+quote(relation.Subject)+" = "+q.parameter(q.scope.Subject))
	}

	conditions = append(conditions, q.filter(row, where, &relatedRef{relation: relation, alias: alias}))

	relationColumn := func(column string) string { return alias + "." + quote(relation.Key[column]) }

	if isRelated && len(key) == 1 && !isCorrelated(where) {
		// Uncorrelated, so it can run once: the row's key column is among the related rows'
		query := "SELECT " + relationColumn(key[0]) + " FROM " + from + " WHERE " + andSQL(conditions)

		return q.inSubquery(matchedColumnOf(binding, row.alias, key[0]), query)
	}

	match := make([]string, 0, len(key)+len(conditions))
	for _, column := range key {
		match = append(match, relationColumn(column)+" = "+matchedColumnOf(binding, row.alias, column))
	}

	query := "SELECT 1 FROM " + from + " WHERE " + andSQL(append(match, conditions...))
	if isRelated {
		return "EXISTS (" + query + ")"
	}

	return "NOT EXISTS (" + query + ")"
}

// visible writes a `visible` filter: the row's via columns hold the key of a target row the target view's filter holds
// for.
func (q *queryWriter) visible(row rowRef, filter Filter) string {
	resource, _, _ := strings.Cut(filter.View, ".")

	target := q.translator.bindings[resource]

	targetRow := rowRef{resource: resource, alias: q.subqueryAlias(row.alias)}
	targetKey := q.translator.policy.resources[resource].key
	key := make([]string, len(targetKey))

	for index, column := range targetKey {
		key[index] = columnOf(target, targetRow.alias, column)
	}

	query := "SELECT " + strings.Join(key, ", ") + " FROM " + tableOf(target.Schema, target.Table) + " " +
		targetRow.alias + " WHERE " + q.filter(targetRow, *filter.Where, nil)
	via := make([]string, len(filter.Via))

	for index, column := range filter.Via {
		via[index] = matchedColumnOf(q.translator.bindings[row.resource], row.alias, column)
	}

	if len(via) == 1 {
		return q.inSubquery(via[0], query)
	}

	return joinSQL(via, ", ") + " IN (" + query + ")"
}
