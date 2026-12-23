package golang

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// Names of the shapes of types that hold no others.
const (
	shapeAny     = "any"
	shapeNever   = "never"
	shapeNull    = "null"
	shapeBoolean = "boolean"
	shapeNumber  = "number"
	shapeInteger = "integer"
	shapeString  = "string"
	shapeObject  = "object"
)

// basicShapes are the shapes of those types, as fields of a geneverShape. Any value is a shape of no kind, and never a
// union without variants.
//
//nolint:gochecknoglobals // Never changed
var basicShapes = map[string]string{
	shapeAny:     "",
	shapeNever:   "variants: []string{}",
	shapeNull:    "kind: 'n'",
	shapeBoolean: "kind: 'b'",
	shapeNumber:  "kind: 'f'",
	shapeInteger: "kind: 'f', isInteger: true",
	shapeString:  "kind: 's'",
	shapeObject:  "kind: 'o', other: \"" + shapeAny + "\"",
}

// shapes are the entries of a generated file's geneverShapes: what the values of the types of its unions look like, for
// geneverPick to tell their variants apart.
type shapes struct {
	g *generator
	// byKey are the names of the types' shapes, by the types' keys.
	byKey map[string]string
	names *namespace
	// entries are the fields of each shape, by name.
	entries map[string]string
}

func newShapes(gen *generator) *shapes {
	names := newNamespace()
	for name := range basicShapes {
		names.used[name] = true
	}

	return &shapes{g: gen, byKey: map[string]string{}, names: names, entries: map[string]string{}}
}

// of returns the name of a type's shape, from hint unless it has one, adding it and the shapes it holds. It accepts what
// the type's Go type reads, but for literals, which Go types don't restrict, and which tell variants apart too.
func (s *shapes) of(typ *model.Type, hint string) string {
	switch typ.Kind {
	case model.KindReference:
		return s.of(s.g.named[typ.Name], typ.Name)
	case model.KindKeyword:
		return s.basic(keywordShape(typ.Keyword))
	case model.KindTemplate:
		return s.basic(shapeString)
	case model.KindIntersection:
		if !s.g.isObjectish(typ) {
			return s.class(typ)
		}
	case model.KindObject, model.KindArray, model.KindTuple, model.KindUnion, model.KindLiteral:
	}

	key := typ.Key()
	if name, ok := s.byKey[key]; ok {
		return name
	}

	// Named before the shapes it holds, as one may hold this one
	name := s.names.reserve(hint)
	s.byKey[key] = name
	s.entries[name] = s.entry(typ, name)

	return name
}

func (s *shapes) basic(name string) string {
	s.entries[name] = basicShapes[name]

	return name
}

func keywordShape(keyword model.Keyword) string {
	switch keyword {
	case model.Never:
		return shapeNever
	case model.Boolean:
		return shapeBoolean
	case model.Null:
		return shapeNull
	case model.Number:
		return shapeNumber
	case model.Integer:
		return shapeInteger
	case model.String:
		return shapeString
	case model.AnyObject:
		return shapeObject
	case model.Unknown:
	}

	return shapeAny
}

// class is the shape of a type written as classType writes it.
func (s *shapes) class(typ *model.Type) string {
	if s.g.classOf(typ) == model.ClassArray {
		return s.of(model.Array(model.UnknownType), "array")
	}

	return s.basic(s.scalar(typ))
}

// scalar is the name of the basic shape of a type's class.
func (s *shapes) scalar(typ *model.Type) string {
	switch s.g.classOf(typ) {
	case model.ClassString:
		return shapeString
	case model.ClassNumber:
		if s.g.isInteger(typ) {
			return shapeInteger
		}

		return shapeNumber
	case model.ClassBoolean:
		return shapeBoolean
	case model.ClassNull:
		return shapeNull
	case model.ClassArray, model.ClassObject, model.ClassNone:
	}

	return shapeAny
}

// entry writes the shape of a type that has one of its own.
func (s *shapes) entry(typ *model.Type, name string) string {
	switch typ.Kind {
	case model.KindUnion:
		return "variants: " + s.variants(typ, name)
	case model.KindLiteral:
		return s.literals([]*model.Type{typ})
	case model.KindArray:
		return fmt.Sprintf("kind: 'a', other: %q", s.of(typ.Element, name+"[]"))
	case model.KindTuple:
		return s.tuple(typ, name)
	// The kinds left are objects: `of` returns the shape of any other
	case model.KindObject, model.KindIntersection, model.KindKeyword, model.KindTemplate, model.KindReference:
	}

	return s.object(typ, name)
}

// variants are the shapes of a union's variants, in the order of the variants of its Go type.
func (s *shapes) variants(typ *model.Type, name string) string {
	groups := variantMembers(typ.Members)
	names := make([]string, len(groups))

	for position, group := range groups {
		hint := name + "|" + strconv.Itoa(position)
		if group[0].Kind != model.KindLiteral {
			names[position] = s.of(group[0], hint)

			continue
		}

		names[position] = s.names.reserve(hint)
		s.entries[names[position]] = s.literals(group)
	}

	return stringSlice(names)
}

// literals is the shape of literals of one class.
func (s *shapes) literals(literals []*model.Type) string {
	values := make([]string, len(literals))
	for i, literal := range literals {
		values[i] = exactLiteral(literal.Literal)
	}

	return basicShapes[s.scalar(model.Union(literals...))] + ", literals: []any{" + strings.Join(values, ", ") + "}"
}

// exactLiteral writes a literal value as geneverPick compares it: a number a float64 would round is an int64.
func exactLiteral(value any) string {
	if _, ok := value.(int64); ok {
		return goInteger + "(" + goLiteral(value) + ")"
	}

	return taggedLiteral(value)
}

func (s *shapes) tuple(typ *model.Type, name string) string {
	items := make([]string, len(typ.Elements))
	required := 0

	for i, element := range typ.Elements {
		items[i] = s.of(element.Type, name+"["+strconv.Itoa(i)+"]")

		if !element.Optional {
			required = i + 1
		}
	}

	entry := fmt.Sprintf("kind: 'a', items: %s, required: %d", stringSlice(items), required)
	if typ.Rest != nil {
		entry += fmt.Sprintf(", other: %q", s.of(typ.Rest, name+"[]"))
	}

	return entry
}

func (s *shapes) object(typ *model.Type, name string) string {
	properties, index := s.g.shape(typ)

	var fields strings.Builder

	for _, property := range properties {
		fmt.Fprintf(&fields, "\n{key: %q, shape: %q, isRequired: %t},",
			property.Name, s.of(property.Type, name+"."+property.Name), !property.Optional)
	}

	entry := "kind: 'o'"
	if fields.Len() > 0 {
		entry += ", fields: []geneverField{" + fields.String() + "\n}"
	}

	// An index of only never is of an operation's input, whose struct ignores other keys (see declareObject)
	switch other := s.g.indexValue(index); {
	case len(index) == 0:
	case other.Is(model.Never):
		entry += fmt.Sprintf(", other: %q", s.basic(shapeAny))
	default:
		entry += fmt.Sprintf(", other: %q", s.of(other, name+"{}"))
	}

	return entry
}

// code is the declaration of geneverShapes.
func (s *shapes) code() string {
	var code strings.Builder

	code.WriteString("// geneverShapes are what the values of the types of unions look like, for geneverPick to tell variants apart.\n" +
		"var geneverShapes = map[string]geneverShape{\n")

	for _, name := range sortedKeys(s.entries) {
		fmt.Fprintf(&code, "\t%q: {%s},\n", name, s.entries[name])
	}

	code.WriteString("}")

	return code.String()
}
