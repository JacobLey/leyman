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

// PostgresOrder is the order of a page, by the resource's key.
type PostgresOrder string

const (
	// PostgresAscending orders a page by ascending key.
	PostgresAscending PostgresOrder = "asc"
	// PostgresDescending orders a page by descending key.
	PostgresDescending PostgresOrder = "desc"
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
	// After holds the key of the last row of the page before (it may hold other columns, which aren't read), or is
	// nil for the first page.
	After map[string]any
	// Order is the page's order by key: "" is [PostgresAscending].
	Order PostgresOrder
}

// PostgresTranslator turns scopes of one policy into Postgres SQL. Each method selects the same rows: every row the
// gate allows, and exactly those when the scope is exact. Columns are compared as Postgres compares them, so compared
// string columns need a deterministic collation (SPEC.md section 13). A `timestamp` column holds epoch milliseconds as
// a `bigint`, or is bound as `timestamptz` and compared as the floor of its epoch milliseconds.
//
// It expects a scope from [Gate.Scope] for the same policy. It checks the scope's resource, relations and delegations
// against the bindings, but writes the rest as given. Selecting from a scope built by hand is safe for what callers
// see, since a scope only narrows the candidates and the gate still decides every row; it just selects other rows.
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

// Page writes a page of candidate rows, every column under its policy name, in key order: one `SELECT` per branch of
// the scope, merged by `UNION`, so each can use its own index.
func (t *PostgresTranslator) Page(scope Scope, options PageQueryOptions) (PostgresQuery, error) {
	resource, binding, err := t.resourceOf(scope)
	if err != nil {
		return PostgresQuery{}, err
	}

	if options.Limit <= 0 {
		return PostgresQuery{}, usageError("Limit must be a positive integer")
	}

	if options.Order != "" && options.Order != PostgresAscending && options.Order != PostgresDescending {
		return PostgresQuery{}, usageError("Order must be %q or %q", PostgresAscending, PostgresDescending)
	}

	var after *prepared

	if options.After != nil {
		after, err = prepare(resource, options.After, resource.key, func(column, message string) error {
			return usageError("After must hold the key: %s %s", column, message)
		})
		if err != nil {
			return PostgresQuery{}, err
		}
	}

	query := t.writer(scope, false)
	paging := &pageWriter{
		query: query, resource: resource, binding: binding, after: after, limit: options.Limit,
		isDescending: options.Order == PostgresDescending,
	}

	return finish(paging.write(scope.Branches), query.values, 1), nil
}

// pageWriter writes a page query.
type pageWriter struct {
	query        *queryWriter
	resource     *compiledResource
	binding      PostgresResource
	after        *prepared
	limit        int
	isDescending bool
}

func (p *pageWriter) orderBy(key []string) string {
	direction := " ASC"
	if p.isDescending {
		direction = " DESC"
	}

	parts := make([]string, len(key))
	for index, column := range key {
		parts[index] = column + direction
	}

	return "ORDER BY " + strings.Join(parts, ", ")
}

func (p *pageWriter) selectBranches(branches []Filter) string {
	conditions := []string{p.query.where("t", branches)}
	ownKey := make([]string, len(p.resource.key))
	last := make([]string, len(p.resource.key))

	for index, column := range p.resource.key {
		ownKey[index] = columnOf(p.binding, "t", column)
	}

	if p.after != nil {
		for index, column := range p.resource.key {
			last[index] = p.query.parameter(p.after.key[column])
		}

		operator := " > "
		if p.isDescending {
			operator = " < "
		}

		conditions = append(conditions, joinSQL(ownKey, ", ")+operator+joinSQL(last, ", "))
	}

	columns := slices.SortedFunc(slices.Values(p.resource.columnNames), byCodeUnit)
	selected := make([]string, len(columns))

	for index, column := range columns {
		selected[index] = columnOf(p.binding, "t", column) + " AS " + quote(column)
	}

	return strings.Join([]string{
		"SELECT", strings.Join(selected, ", "), "FROM", tableOf(p.binding.Schema, p.binding.Table), "t WHERE",
		andSQL(conditions), p.orderBy(ownKey), "LIMIT", p.query.parameter(p.limit),
	}, " ")
}

func (p *pageWriter) write(branches []Filter) string {
	if len(branches) <= 1 {
		return p.selectBranches(branches)
	}

	// One query per branch, each able to use its own index, merged in key order
	selects := make([]string, len(branches))

	for index, branch := range branches {
		selects[index] = "(" + p.selectBranches([]Filter{branch}) + ")"
	}

	key := make([]string, len(p.resource.key))
	for index, column := range p.resource.key {
		key[index] = quote(column)
	}

	columns := slices.SortedFunc(slices.Values(p.resource.columnNames), byCodeUnit)
	for index, column := range columns {
		columns[index] = "t." + quote(column)
	}

	return strings.Join([]string{
		"SELECT", strings.Join(columns, ", "), "FROM (" + strings.Join(selects, " UNION ") + ") AS t",
		p.orderBy(key), "LIMIT", p.query.parameter(p.limit),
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

	for _, filter := range append(slices.Clone(scope.Branches), scope.Filter) {
		if err := t.checkBound(scope.Resource, filter); err != nil {
			return nil, PostgresResource{}, err
		}
	}

	return resource, binding, nil
}

// checkBound checks the bindings have every relation and delegated resource a filter reads, so writing it can't fail.
func (t *PostgresTranslator) checkBound(resource string, filter Filter) error {
	switch filter.Op {
	case FilterRelated, FilterUnrelated:
		if _, ok := t.bindings[resource].Facts[filter.Fact]; !ok {
			return usageError("bindings.%s.Facts has no relation for %s", resource, jsonText(filter.Fact))
		}
	case keyVisible:
		target, _, _ := strings.Cut(filter.View, ".")
		if _, ok := t.bindings[target]; !ok {
			return usageError("bindings has no table for %s", jsonText(target))
		}

		return t.checkBound(target, *filter.Where)
	case FilterConst, FilterAnd, FilterOr, FilterNot, FilterIsNull, FilterEq, FilterNe, FilterLt, FilterLe, FilterGt, FilterGe, FilterIn, FilterIntersects:
	}

	for _, part := range filter.Parts {
		if err := t.checkBound(resource, part); err != nil {
			return err
		}
	}

	return nil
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
		return "(date_trunc('milliseconds', " + other.sql + ") + INTERVAL '1 millisecond')"
	case other.isTime:
		return "date_trunc('milliseconds', " + other.sql + ")"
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
