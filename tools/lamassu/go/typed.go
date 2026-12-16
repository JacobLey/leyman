package lamassu

import (
	"fmt"
	"reflect"
	"slices"
	"strings"
	"time"
)

// The typed layer: Go structs bound to a policy's resources, views and ops, checked once when bound, over the untyped
// calls. Go can't type a string literal, so a name or field that doesn't fit fails when it is bound, not when the
// program compiles: bind at startup (the Must functions, in package-level variables) and that is the same moment.
//
// A column maps to an exported field: by a `lamassu:"column"` tag, else by name ignoring case, as encoding/json
// matches (ID holds id, FolderID holds folderId). Unexported fields and fields tagged `lamassu:"-"` are skipped. The
// field's type follows the column's:
//
//   - a string column is held by any type of kind string, a boolean by bool, and an integer by int64;
//   - a timestamp by a time.Time (in UTC when decoded) or an int64 of milliseconds since the Unix epoch;
//   - a set<string> by a []string and a set<integer> by a []int64, whose order isn't kept, as a set has none;
//   - a nullable column (T?) by a pointer to its type, nil for null.
//
// Integers are int64 only, so a value the gate returns always fits the field it decodes into; one beyond 2^53 still
// fails per call, as the gate holds integers to JSON's safe range.

// Table is a row struct and a key struct bound to a resource.
type Table[Row, Key any] struct {
	policy   *Policy
	resource *compiledResource
	row      *codec
	key      *codec
}

// Projection is a struct bound to a resource's required views: the Go stand-in for a row restricted to their columns.
// A projection of no views (of struct{}) is a write that returns no row.
type Projection[P, Row, Key any] struct {
	table *Table[Row, Key]
	views []string
	codec *codec
}

// Op is a patch struct bound to an update op of a resource: each field a [Field] of a column the op writes.
type Op[Patch, Row, Key any] struct {
	table *Table[Row, Key]
	name  string
	codec *codec
}

// Field is a column of a patch: Set false leaves the column as it is, so a patch sets only what it names.
type Field[T any] struct {
	Value T
	Set   bool
}

// To is a patch field that sets the column to value.
func To[T any](value T) Field[T] {
	return Field[T]{Value: value, Set: true}
}

// given is what a patch field sets, which the codec reads without knowing T.
func (f Field[T]) given() (any, bool) {
	return f.Value, f.Set
}

type patchField interface {
	given() (any, bool)
}

// Bind ties a row struct and a key struct to a resource. Every column must have exactly one field of Row, and Key's
// fields must be exactly the key columns; a field that holds no column, or matches two, fails it ([KindUsage]).
func Bind[Row, Key any](policy *Policy, resource string) (*Table[Row, Key], error) {
	compiled, err := policy.resource(resource)
	if err != nil {
		return nil, err
	}

	row, err := bindCodec(compiled, reflect.TypeFor[Row](), compiled.columnNames, true, false)
	if err != nil {
		return nil, err
	}

	key, err := bindCodec(compiled, reflect.TypeFor[Key](), compiled.key, true, false)
	if err != nil {
		return nil, err
	}

	return &Table[Row, Key]{policy: policy, resource: compiled, row: row, key: key}, nil
}

// MustBind is [Bind], panicking on its error: a binding that doesn't fit is a programming error, best found at init.
func MustBind[Row, Key any](policy *Policy, resource string) *Table[Row, Key] {
	return must(Bind[Row, Key](policy, resource))
}

// Project ties a struct to required views of a table's resource: each field must be a key column or a column one of
// the views shows. Calls with it return rows of type P, and ask for exactly these views.
func Project[P, Row, Key any](table *Table[Row, Key], views ...string) (*Projection[P, Row, Key], error) {
	allowed := []string{}

	for _, name := range views {
		view, ok := table.resource.views[name]
		if !ok {
			return nil, usageError("%s has no view %q", table.resource.name, name)
		}

		allowed = append(allowed, view.columns...)
	}

	if len(views) > 0 {
		allowed = append(allowed, table.resource.key...)
	}

	slices.Sort(allowed)

	projected, err := bindCodec(table.resource, reflect.TypeFor[P](), slices.Compact(allowed), false, false)
	if err != nil {
		return nil, err
	}

	// Never nil: a projection of no views asks for none, which a write takes as "return no row"
	return &Projection[P, Row, Key]{table: table, views: append([]string{}, views...), codec: projected}, nil
}

// MustProject is [Project], panicking on its error.
func MustProject[P, Row, Key any](table *Table[Row, Key], views ...string) *Projection[P, Row, Key] {
	return must(Project[P](table, views...))
}

// OpOf ties a patch struct to an update op of a table's resource: each field must be a [Field] of a column the op
// writes, of the column's type.
func OpOf[Patch, Row, Key any](table *Table[Row, Key], name string) (*Op[Patch, Row, Key], error) {
	writes := table.resource.writes
	if writes == nil {
		return nil, usageError("%s declares no writes", table.resource.name)
	}

	found, ok := writes.ops[name]
	if !ok || kindOf(found) != keyUpdate {
		return nil, usageError("%s has no update op %q", table.resource.name, name)
	}

	patch, err := bindCodec(table.resource, reflect.TypeFor[Patch](), found.columns, false, true)
	if err != nil {
		return nil, err
	}

	return &Op[Patch, Row, Key]{table: table, name: name, codec: patch}, nil
}

// MustOp is [OpOf], panicking on its error.
func MustOp[Patch, Row, Key any](table *Table[Row, Key], name string) *Op[Patch, Row, Key] {
	return must(OpOf[Patch](table, name))
}

func must[T any](value *T, err error) *T {
	if err != nil {
		panic(err)
	}

	return value
}

// Candidates are rows as a page's fetcher returns them.
func (t *Table[Row, Key]) Candidates(rows []Row) Candidates {
	return RowCandidates(encodeAll(t.row, rows))
}

// KeyCandidates are keys as a page's fetcher returns them, whose rows the gate loads.
func (t *Table[Row, Key]) KeyCandidates(keys []Key) Candidates {
	return KeyCandidates(encodeAll(t.key, keys))
}

// on fails unless the gate decides the policy the table is bound to: another policy's columns may differ.
func (t *Table[Row, Key]) on(gate *Gate) error {
	if gate.policy != t.policy {
		return usageError("%s is bound to another policy than the gate's", t.resource.name)
	}

	return nil
}

// codec reads a struct's fields as a resource's columns, and writes them back.
type codec struct {
	fields []fieldCodec
}

type fieldCodec struct {
	column string
	index  int
	typ    *valueType
	// patch is a [Field], whose Value is written only when it is Set.
	patch bool
}

var timeType = reflect.TypeFor[time.Time]() //nolint:gochecknoglobals // A type, never changed

// bindCodec places each exported field of a struct on one of the allowed columns, checking its type; every says each
// allowed column must have a field.
func bindCodec(resource *compiledResource, goType reflect.Type, allowed []string, every, patch bool) (*codec, error) {
	if goType.Kind() != reflect.Struct {
		return nil, usageError("%s must be a struct to bind to %s", goType, resource.name)
	}

	out := &codec{fields: nil}
	placed := map[string]string{}

	for index := range goType.NumField() {
		field := goType.Field(index)

		tag := field.Tag.Get("lamassu")
		if !field.IsExported() || tag == "-" {
			continue
		}

		column, err := placeField(resource, goType, field, tag, allowed)
		if err != nil {
			return nil, err
		}

		if other, ok := placed[column]; ok {
			return nil, usageError("%s.%s and %s.%s both hold %s", goType, other, goType, field.Name, column)
		}

		placed[column] = field.Name

		if err := checkField(resource, goType, field, column, patch); err != nil {
			return nil, err
		}

		out.fields = append(out.fields, fieldCodec{
			column: column, index: index, typ: resource.columns[column], patch: patch,
		})
	}

	if every {
		return out, everyPlaced(resource, goType, allowed, placed)
	}

	return out, nil
}

// everyPlaced fails unless each column has a field.
func everyPlaced(resource *compiledResource, goType reflect.Type, columns []string, placed map[string]string) error {
	for _, column := range columns {
		if _, ok := placed[column]; !ok {
			return usageError("%s has no field for %s.%s", goType, resource.name, column)
		}
	}

	return nil
}

func placeField(resource *compiledResource, goType reflect.Type, field reflect.StructField, tag string,
	allowed []string,
) (string, error) {
	where := fmt.Sprintf("%s.%s", goType, field.Name)

	if tag != "" {
		if !slices.Contains(allowed, tag) {
			return "", usageError("%s is tagged %q, which isn't one of %s's columns here (%s)", where, tag,
				resource.name, strings.Join(allowed, ", "))
		}

		return tag, nil
	}

	matches := slices.DeleteFunc(slices.Clone(allowed), func(column string) bool {
		return !strings.EqualFold(column, field.Name)
	})

	switch len(matches) {
	case 0:
		return "", usageError("%s matches none of %s's columns here (%s): tag it, or skip it with `lamassu:\"-\"`",
			where, resource.name, strings.Join(allowed, ", "))
	case 1:
		return matches[0], nil
	default:
		return "", usageError("%s matches %s, which differ only in case: tag it", where, strings.Join(matches, " and "))
	}
}

func checkField(resource *compiledResource, goType reflect.Type, field reflect.StructField, column string,
	patch bool,
) error {
	fieldType := field.Type
	if patch {
		if !fieldType.Implements(reflect.TypeFor[patchField]()) {
			return usageError("%s.%s must be a lamassu.Field, as a patch's fields are", goType, field.Name)
		}

		fieldType = fieldType.Field(0).Type
	}

	typ := resource.columns[column]
	if !fitsColumn(fieldType, typ) {
		return usageError("%s.%s is %s, which can't hold %s.%s (%s)", goType, field.Name, fieldType, resource.name,
			column, typ.name())
	}

	return nil
}

func fitsColumn(goType reflect.Type, typ *valueType) bool {
	if typ.nullable {
		if goType.Kind() != reflect.Pointer {
			return false
		}

		goType = goType.Elem()
	}

	if typ.kind == setType {
		return goType.Kind() == reflect.Slice && fitsScalar(goType.Elem(), typ.scalar)
	}

	return fitsScalar(goType, typ.scalar)
}

func fitsScalar(goType reflect.Type, scalar string) bool {
	switch scalar {
	case scalarString:
		return goType.Kind() == reflect.String
	case scalarBoolean:
		return goType.Kind() == reflect.Bool
	case scalarTimestamp:
		return goType == timeType || goType.Kind() == reflect.Int64
	}

	return goType.Kind() == reflect.Int64
}

func encodeAll[T any](c *codec, values []T) []map[string]any {
	out := make([]map[string]any, len(values))
	for index := range values {
		out[index] = c.encode(reflect.ValueOf(&values[index]).Elem())
	}

	return out
}

// encode writes a struct as a row of fresh values: no slice of the struct's reaches the gate.
func (c *codec) encode(value reflect.Value) map[string]any {
	out := map[string]any{}

	for _, field := range c.fields {
		cell := value.Field(field.index)

		if field.patch {
			given, isSet := cell.Interface().(patchField).given() //nolint:forcetypeassert // Checked when bound
			if !isSet {
				continue
			}

			cell = reflect.ValueOf(given) // T is concrete, so a nil pointer keeps its type
		}

		out[field.column] = encodeValue(cell, field.typ)
	}

	return out
}

func encodeValue(cell reflect.Value, typ *valueType) any {
	if typ.nullable {
		if cell.IsNil() {
			return nil
		}

		cell = cell.Elem()
	}

	if typ.kind != setType {
		return encodeScalar(cell)
	}

	out := make([]any, cell.Len())
	for index := range out {
		out[index] = encodeScalar(cell.Index(index))
	}

	return out
}

func encodeScalar(cell reflect.Value) any {
	if at, isTime := reflect.TypeAssert[time.Time](cell); isTime {
		return at.UnixMilli()
	}

	if cell.Kind() == reflect.String {
		return cell.String()
	}

	if cell.Kind() == reflect.Bool {
		return cell.Bool()
	}

	return cell.Int() // The only other kind a field may have
}

func decodeAll[T any](c *codec, rows []map[string]any) []T {
	out := make([]T, len(rows))
	for index, row := range rows {
		c.decode(reflect.ValueOf(&out[index]).Elem(), row)
	}

	return out
}

// decodeRow is a row the gate holds as a new struct, nil for no row.
func decodeRow[T any](c *codec, row map[string]any) *T {
	if row == nil {
		return nil
	}

	return &decodeAll[T](c, []map[string]any{row})[0]
}

// decode reads a row the gate returned, whose values it has checked, into a struct of fresh values.
func (c *codec) decode(target reflect.Value, row map[string]any) {
	for _, field := range c.fields {
		decodeValue(target.Field(field.index), field.typ, row[field.column])
	}
}

func decodeValue(cell reflect.Value, typ *valueType, raw any) {
	if raw == nil {
		return
	}

	if typ.nullable {
		cell.Set(reflect.New(cell.Type().Elem()))
		cell = cell.Elem()
	}

	if typ.kind != setType {
		decodeScalar(cell, typ.scalar, raw)

		return
	}

	list := reflect.ValueOf(raw)
	out := reflect.MakeSlice(cell.Type(), list.Len(), list.Len())

	for index := range list.Len() {
		decodeScalar(out.Index(index), typ.scalar, list.Index(index).Interface())
	}

	cell.Set(out)
}

func decodeScalar(cell reflect.Value, scalar string, raw any) {
	value, _ := scalarOf(scalar, raw) // The gate checked it

	switch read := value.(type) {
	case string:
		cell.SetString(read)
	case bool:
		cell.SetBool(read)
	case int64:
		if cell.Kind() == reflect.Int64 {
			cell.SetInt(read)
		} else {
			cell.Set(reflect.ValueOf(time.UnixMilli(read).UTC()))
		}
	}
}
