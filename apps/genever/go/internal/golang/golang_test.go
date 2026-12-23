package golang_test

import (
	"go/ast"
	"go/build/constraint"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/golang"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// A schema's named types, the first of which is Schema, with JSON values its types must read and write back
// unchanged, and values they must fail to read.
type testCase struct {
	name   string
	types  []convert.NamedType
	accept []string
	reject []string
}

func named(name string, typ *model.Type) convert.NamedType {
	return convert.NamedType{Doc: nil, Type: typ, Name: name, Pointer: "", Result: nil}
}

func prop(name string, typ *model.Type, optional bool) model.Property {
	return model.Property{Doc: nil, Type: typ, Name: name, Pointer: "", Optional: optional}
}

func object(properties ...model.Property) *model.Type {
	return model.Object(properties, nil)
}

// everyValue is the members of a type of any value, with object for its objects.
func everyValue(object *model.Type) []*model.Type {
	return []*model.Type{
		model.Array(model.UnknownType), model.BooleanType, model.NullType, model.NumberType, object, model.StringType,
	}
}

func openObject(value *model.Type, properties ...model.Property) *model.Type {
	return model.Object(properties, []model.Index{{Key: model.StringType, Value: value}})
}

func element(typ *model.Type, optional bool) model.Element {
	return model.Element{Type: typ, Optional: optional}
}

func template(prefix string) *model.Type {
	return model.Template([]model.TemplatePart{{Text: prefix, IsString: false}, {Text: "", IsString: true}})
}

func lit(value any) *model.Type {
	return model.Literal(value)
}

func ref(name string) *model.Type {
	return model.Reference(name)
}

//nolint:gochecknoglobals // Never changed
var doc = &model.Doc{
	Description: "A description.",
	Title:       "A title",
	Tags:        []model.Tag{{Name: "format", Text: "email"}},
	Deprecated:  true,
}

func objectCase() testCase {
	documented := prop("name", model.StringType, false)
	documented.Doc = doc

	schema := named("Schema", openObject(model.NumberType,
		documented,
		prop("nick", model.StringType, true),
		prop("note", model.Union(model.StringType, model.NullType), true),
		prop("meta", model.UnknownType, true),
		prop("gone", model.NeverType, true),
		prop("friend", ref("MaybeFriend"), false),
		prop("MarshalJSON", model.IntegerType, false),
		prop("a-b", model.BooleanType, false),
		prop("aB", model.StringType, true),
		prop("1x", model.NullType, false),
		prop("\u540d", model.ObjectType, true),
	))
	schema.Doc = doc

	return testCase{
		name: "objects",
		types: []convert.NamedType{
			schema,
			named("MaybeFriend", model.Union(ref("Friend"), model.NullType)),
			named("Friend", object(prop("id", model.StringType, false))),
		},
		accept: []string{
			`{"name": "a", "friend": null, "MarshalJSON": 1, "a-b": true, "1x": null}`,
			`{"name": "a", "nick": "n", "note": null, "meta": {"x": [1]}, "friend": {"id": "f"}, "MarshalJSON": 2,
				"a-b": false, "aB": "c", "1x": null, "\u540d": {"k": 1}, "extra": 1.5}`,
			`{"name": "a", "note": "b", "friend": null, "MarshalJSON": 1, "a-b": true, "1x": null}`,
		},
		reject: []string{`{"extra": "s"}`, `{"1x": 1}`, `[]`},
	}
}

func tupleCases() []testCase {
	return []testCase{
		{
			name: "tuples",
			types: []convert.NamedType{named("Schema", model.Tuple(
				[]model.Element{element(model.StringType, false), element(model.NumberType, true)},
				model.BooleanType,
			))},
			accept: []string{`["a"]`, `["a", 1]`, `["a", 1, true, false]`},
			reject: []string{`[]`, `[1]`, `["a", "b"]`, `["a", 1, 2]`, `{}`},
		},
		{
			name: "closedtuples",
			types: []convert.NamedType{named("Schema", model.Tuple([]model.Element{
				element(model.IntegerType, false),
				element(model.Union(model.StringType, model.NullType), true),
				element(model.UnknownType, true),
				element(model.NeverType, true),
			}, nil))},
			accept: []string{`[1]`, `[1, null]`, `[1, "a", {"x": 1}]`, `[1, "a", null]`},
			reject: []string{`[1, "a", 2, 3]`, `[1, "a", 2, 3, 4]`},
		},
		{
			// A closed struct in a variant other than an object's holds only its own keys, so the first variant doesn't
			// take every object, dropping the keys it lacks
			name: "closedvariants",
			types: []convert.NamedType{named("Schema", model.Union(
				model.Tuple([]model.Element{element(object(), false)}, nil),
				model.Tuple([]model.Element{element(object(prop("B", lit("b"), false)), false)}, nil),
			))},
			accept: []string{`[{}]`, `[{"B": "b"}]`},
			reject: []string{`[{"C": 1}]`, `[{"b": "b"}]`},
		},
		{
			// Such as `"const": []`
			name:   "emptytuples",
			types:  []convert.NamedType{named("Schema", model.Tuple(nil, nil))},
			accept: []string{`[]`},
			reject: []string{`[1]`, `{}`},
		},
	}
}

func unionCases() []testCase {
	loose := named("Loose", model.UnknownType)
	tagged := named("Schema", model.Union(
		object(prop("kind", lit("a"), false), prop("a", model.StringType, false)),
		object(prop("kind", model.Union(lit(1.0), lit(2.0)), false), prop("b", model.NumberType, true)),
		object(prop("kind", lit(true), false)),
		model.NumberType,
		ref("Loose"),
	))
	tagged.Doc = doc

	return append([]testCase{
		{
			name: "variants",
			types: []convert.NamedType{
				named("Schema", model.Union(
					template("a"), model.IntegerType, model.BooleanType, model.Array(model.StringType), ref("Friend"),
					model.Intersection(ref("Friend"), object(prop("z", model.NumberType, false))), ref("Loose"),
				)),
				named("Friend", openObject(model.NumberType, prop("id", model.StringType, false))),
				loose,
			},
			accept: []string{
				`"abc"`, `1`, `1.5`, `true`, `["s"]`, `[1]`, `{"id": "a"}`, `{"id": "a", "n": 2}`, `{"id": "a", "z": 1}`,
				`{"q": "x"}`, `null`,
			},
			reject: nil,
		},
		{
			name:   "tagged",
			types:  []convert.NamedType{tagged, loose},
			accept: []string{`{"kind": "a", "a": "x"}`, `{"kind": 2}`, `{"kind": 1, "b": 3}`, `{"kind": true}`, `{"kind": "z"}`, `"s"`, `1.5`},
			reject: nil,
		},
	}, append(objectUnionCases(), literalUnionCases()...)...)
}

func objectUnionCases() []testCase {
	return []testCase{
		{
			name: "picked",
			types: []convert.NamedType{named("Schema", model.Union(
				object(prop("a", model.NumberType, false)),
				object(prop("b", model.NumberType, false), prop("c", model.NumberType, true)),
				object(prop("a", model.NumberType, false), prop("d", model.NumberType, false)),
			))},
			accept: []string{`{"a": 1}`, `{"b": 1, "c": 2}`, `{"b": 1}`, `{"a": 1, "d": 2}`},
			reject: []string{`{"z": 1}`, `{"a": 1, "z": 1}`, `"s"`},
		},
		{
			// A value the variant fitting its keys best fails to decode, as `{"a": 1}` of the closed first one, goes on to
			// the next that may hold it, where the first one's error ended decoding
			name: "fallback",
			types: []convert.NamedType{named("Schema", model.Union(
				object(prop("a", model.StringType, true)),
				openObject(model.UnknownType, prop("b", model.NumberType, true)),
			))},
			accept: []string{`{"a": "x"}`, `{"a": 1}`, `{"b": 1, "a": true}`},
			reject: []string{`{"a": "x", "b": "y"}`, `{"b": "y"}`},
		},
		{
			name: "untagged",
			types: []convert.NamedType{named("Schema", model.Union(
				object(prop("k", lit("a"), false), prop("m", lit("c"), false)),
				object(prop("j", lit("b"), false), prop("m", lit("c"), false)),
			))},
			accept: []string{`{"k": "a", "m": "c"}`, `{"j": "b", "m": "c"}`},
			reject: nil,
		},
		{
			name: "discriminated",
			types: []convert.NamedType{named("Schema", model.Union(
				object(prop("kind", lit("a"), false), prop("v", model.StringType, true)),
				object(prop("kind", model.Union(lit(1.0), lit(true)), false), prop("v", model.NumberType, true)),
			))},
			accept: []string{`{"kind": "a", "v": "x"}`, `{"kind": 1, "v": 1}`, `{"kind": true}`},
			reject: []string{`{"kind": "a", "v": 1}`, `{"kind": "b"}`, `{"v": 1}`, `"a"`},
		},
		{
			// Told apart by the items after the first
			name: "tupleunion",
			types: []convert.NamedType{named("Schema", model.Union(
				model.Tuple([]model.Element{element(model.StringType, false)}, model.StringType),
				model.Tuple([]model.Element{element(model.StringType, false)}, model.NumberType),
			))},
			accept: []string{`["a"]`, `["a", "b"]`, `["a", 1, 2]`},
			reject: []string{`[]`, `["a", 1, "b"]`, `[1]`},
		},
	}
}

func literalUnionCases() []testCase {
	return []testCase{
		{
			name: "literals",
			types: []convert.NamedType{named("Schema", model.Union(
				lit("x"), lit("y"), lit(1.0), lit(-1.5), lit(1e21), lit(true), object(prop("k", lit("o"), false)),
			))},
			accept: []string{`"x"`, `1`, `-1.5`, `1e21`, `true`, `{"k": "o"}`},
			reject: []string{`null`, `[]`},
		},
		{
			name:   "enums",
			types:  []convert.NamedType{named("Schema", model.Union(lit("a"), lit("b"), lit("")))},
			accept: []string{`"a"`, `""`},
			reject: []string{`1`},
		},
		{
			name:   "numberenums",
			types:  []convert.NamedType{named("Schema", model.Union(lit(2.0), lit(-0.5)))},
			accept: []string{`2`, `-0.5`},
			reject: []string{`"2"`, `true`},
		},
		{
			name:   "booleans",
			types:  []convert.NamedType{named("Schema", model.Union(lit(true), lit(false)))},
			accept: []string{`true`, `false`},
			reject: []string{`1`, `"true"`},
		},
	}
}

// namedTypes are the types namedCase's Schema references.
func namedTypes() []convert.NamedType {
	arrays := model.Intersection(
		model.Tuple([]model.Element{element(model.UnknownType, false)}, model.UnknownType),
		model.Tuple([]model.Element{element(model.UnknownType, true)}, nil),
		model.Array(model.StringType),
	)

	return []convert.NamedType{
		named("Anything", model.UnknownType),
		named("Anything2", model.UnknownType),
		named("Nothing", model.NeverType),
		named("Nil", model.NullType),
		named("Nil2", model.NullType),
		named("Text", model.StringType),
		named("Count", model.IntegerType),
		named("Yes", lit(true)),
		named("Flag", model.BooleanType),
		named("Half", lit(0.5)),
		named("Choice", model.Union(lit("a"), lit("b"))),
		named("Only", lit("only")),
		named("Prefixed", model.Intersection(template("a"), template("b"))),
		named("Both", model.Intersection(ref("Text"), ref("Prefixed"))),
		named("NumberBoth", model.Intersection(ref("Count"), ref("Half"))),
		named("BoolBoth", model.Intersection(ref("Yes"), ref("Flag"))),
		named("NullBoth", model.Intersection(ref("Nil"), ref("Nil2"))),
		named("Raw", model.Intersection(ref("Anything"), ref("Anything2"))),
		named("List", arrays),
		named("Loop", model.Intersection(ref("LoopB"), object(prop("x", model.NumberType, true)))),
		named("LoopB", model.Intersection(ref("Loop"), object(prop("y", model.NumberType, true)))),
		named("MaybeText", model.Union(model.StringType, model.NullType)),
		// Types no other key, but doesn't close an intersection, so any object's keys are kept beside it
		named("Untyped", openObject(model.NeverType, prop("x", model.NumberType, true), prop("y", model.NumberType, true))),
		named("Alias", ref("Text")),
	}
}

func namedCase() testCase {
	sample := `{"u": {"any": 1}, "z": null, "s": "t", "i": 3, "t": true, "h": 0.5, "e": "a", "o": "only", "p": "ab",
		"w": "ab", "nb": 2, "bb": false, "nn": null, "r": [1], "l": ["a", 1], "loop": {"x": 1, "y": 2}, "mt": {{mt}},
		"al": "x", "nested": {"q": 1, "x": 2}, "en": "lit", "m": {"a": 1}, "empty": {}, {{tail}}}`

	return testCase{
		name: "named",
		types: append([]convert.NamedType{
			named("Schema", object(
				prop("u", ref("Anything"), false), prop("n", ref("Nothing"), true), prop("z", ref("Nil"), false),
				prop("s", ref("Text"), false), prop("i", ref("Count"), false), prop("t", ref("Yes"), false),
				prop("h", ref("Half"), false), prop("e", ref("Choice"), false), prop("o", ref("Only"), false),
				prop("p", ref("Prefixed"), false), prop("w", ref("Both"), false), prop("nb", ref("NumberBoth"), false),
				prop("bb", ref("BoolBoth"), false), prop("nn", ref("NullBoth"), false), prop("r", ref("Raw"), false),
				prop("l", ref("List"), false), prop("loop", ref("Loop"), true), prop("mt", ref("MaybeText"), false),
				prop("al", ref("Alias"), false),
				prop("nested", model.Intersection(ref("Loop"), object(prop("q", model.NumberType, true))), false),
				prop("en", lit("lit"), false),
				prop("m", openObject(model.IntegerType), false),
				prop("empty", openObject(model.NeverType), false),
				prop("mixed", model.Union(ref("Raw"), template("x")), false),
				prop("extra", openObject(model.NumberType, prop("gone", model.NeverType, true)), true),
				prop("either", model.Intersection(object(prop("a", model.NumberType, false)),
					model.Union(object(prop("b", lit("x"), false)), object(prop("b", lit("y"), false)),
						object(prop("c", model.NumberType, false)))), true),
				prop("anyObject", model.Intersection(model.ObjectType, ref("Untyped")), true),
			)),
		}, namedTypes()...),
		accept: []string{
			strings.NewReplacer("{{mt}}", "null", "{{tail}}", `"mixed": "xy", "extra": {"k": 1},
				"either": {"a": 1, "b": "x"}, "anyObject": {"x": 1, "other": [true]}`).Replace(sample),
			strings.NewReplacer("{{mt}}", `"s"`, "{{tail}}", `"mixed": {"o": 1}`).Replace(sample),
		},
		reject: []string{`{"z": 1}`, `{"n": 1}`},
	}
}

// untaggedCases have properties whose keys a struct tag can't name: encoding/json would cut "a,b" at the comma, skip
// "-", and use the field's name for the rest.
func untaggedCases() []testCase {
	properties := []model.Property{
		prop("-", model.StringType, false), prop("a,b", model.NumberType, true), prop("q'r", model.BooleanType, false),
		prop("", model.Union(model.StringType, model.NullType), true), prop("x\"y`z\\", model.UnknownType, true),
		prop("ok", model.StringType, false),
	}
	full := `{"-": "d", "a,b": 1, "q'r": true, "": null, "x\"y` + "`" + `z\\": [1], "ok": "o"}`
	partial := `{"-": "d", "q'r": false, "": "e", "ok": "o"}`

	return []testCase{
		{
			name:   "tagless",
			types:  []convert.NamedType{named("Schema", object(properties...))},
			accept: []string{full, partial},
			reject: []string{`{"-": 1}`, `{"a,b": "s"}`, `{"": 1}`, `[]`},
		},
		{
			name:   "taglessextra",
			types:  []convert.NamedType{named("Schema", openObject(model.NumberType, properties...))},
			accept: []string{full, partial, `{"-": "d", "q'r": true, "ok": "o", "a": 2, "b": 3}`},
			reject: []string{`{"-": 1}`, `{"a": "s"}`},
		},
	}
}

func allCases() []testCase {
	return slices.Concat(
		[]testCase{objectCase(), namedCase()}, caseCases(), valueCases(), mixedReferenceCases(), shapeCases(), tupleCases(), unionCases(), shapedUnionCases(), integerCases(),
		untaggedCases(),
	)
}

// Values a type can only hold by not being what it seems: an integer beyond an int64, null in an intersection, and a
// variant whose Go type reads JSON with methods of its own.
func valueCases() []testCase {
	return []testCase{
		{
			// An integer an int64 can't hold, or written with a fraction or exponent, fails to decode, never rounds
			name:   "integers",
			types:  []convert.NamedType{named("Schema", model.IntegerType)},
			accept: []string{`9223372036854775807`, `-9223372036854775808`, `9007199254740993`},
			reject: []string{`9223372036854775808`, `-9223372036854775809`, `1e20`, `1e2`, `1.0`, `1.5`},
		},
		{
			// Each member of the intersection, too large to distribute, holds null, so the property does
			name: "nullintersection",
			types: []convert.NamedType{named("Schema", object(prop("a", model.Intersection(
				model.Union(everyValue(openObject(model.UnknownType))...),
				model.Union(everyValue(openObject(model.UnknownType, prop("b", model.NeverType, true)))...),
			), true)))},
			accept: []string{`{"a": null}`, `{"a": {"c": 1}}`, `{}`},
			reject: nil,
		},
		{
			name: "nullloop",
			types: []convert.NamedType{
				named("Schema", object(prop("a", ref("Loop"), true))),
				named("Loop", model.Intersection(ref("Loop"), model.Union(model.NullType, model.NumberType))),
			},
			accept: []string{`{"a": 1}`, `{}`},
			reject: nil,
		},
		{
			// A null and variants of any value, as of a $ref to an unknown type beside other keywords, keep their methods
			name: "methodvariants",
			types: []convert.NamedType{
				named("Schema", model.Union(
					model.Intersection(ref("B"), model.NullType),
					model.Intersection(ref("B"), openObject(model.UnknownType)),
					model.Intersection(ref("B"), model.StringType),
					model.Intersection(ref("B"), ref("C")),
				)),
				named("B", model.UnknownType), named("C", model.UnknownType),
			},
			accept: []string{`{"a": 1}`, `null`, `"x"`, `1`},
			reject: nil,
		},
	}
}

// Where only integers are valid, a number has every digit of an int64: beyond 2^53, a float64 would round it.
func integerCases() []testCase {
	const big = int64(9007199254740993)

	narrowed := model.Intersection(ref("Id"), model.IntegerType)
	optional := func(name string, typ *model.Type) model.Property { return prop(name, typ, true) }

	return []testCase{{
		name: "exactintegers",
		types: []convert.NamedType{
			named("Schema", object(
				optional("narrowed", narrowed), optional("either", model.Union(lit(0.5), model.IntegerType)),
				optional("enum", model.Union(lit(1.0), lit(big))), optional("const", lit(big)), optional("mixed", ref("Mixed")),
				optional("only", model.Intersection(ref("Enum"), model.NumberType)), optional("huge", lit(1e20)),
				optional("objects", model.Union(
					object(prop("id", lit(big), false)), object(prop("id", lit(float64(big-1)), false)),
					object(prop("id", narrowed, false), prop("a", model.NumberType, true)),
				)),
				optional("loop", model.Intersection(ref("Loop"), model.NumberType)),
			)),
			named("Id", model.IntegerType), named("Mixed", model.Union(lit(1.0), lit(2.5))),
			named("Enum", model.Union(lit(3.0), lit(big))), named("Loop", model.Intersection(ref("Loop"), ref("Id"))),
		},
		accept: []string{
			`{"narrowed": 9007199254740993, "either": 9007199254740993, "enum": 9007199254740993, "const": 9007199254740993}`,
			`{"only": 9007199254740993, "mixed": 2.5, "either": 0.5, "huge": 1e20, "loop": 9007199254740993}`,
			`{"objects": {"id": 9007199254740993}}`, `{"objects": {"id": 9007199254740992}}`,
			`{"objects": {"id": 9007199254740991, "a": 1}}`, `{"objects": {"id": -9223372036854775808}}`,
			`{"objects": {"id": 9223372036854775807}}`,
		},
		reject: []string{`{"narrowed": 1.5}`, `{"narrowed": 1e2}`, `{"const": 1.5}`, `{"objects": {"id": 1.5}}`},
	}}
}

// Unions whose variants only the shape of a value tells apart.
func shapedUnionCases() []testCase {
	return []testCase{
		{
			// Objects of every kind of property, and of the keys an operation's input ignores
			name: "shapes",
			types: []convert.NamedType{
				named("Schema", model.Union(
					openObject(model.NeverType, prop("any", model.UnknownType, false), prop("bool", model.BooleanType, true),
						prop("bools", model.Intersection(ref("Any"), model.BooleanType), true),
						prop("array", model.Intersection(ref("Any"), model.Array(model.StringType)), true),
						prop("number", model.Intersection(ref("Any"), model.NumberType), true),
						prop("string", model.Intersection(ref("Any"), model.StringType), true),
						prop("null", model.Intersection(ref("Any"), model.NullType), true),
						prop("gone", model.NeverType, true)),
					object(prop("any", model.StringType, false), prop("object", model.ObjectType, false)),
				)),
				named("Any", model.UnknownType),
			},
			accept: []string{
				`{"any": null, "bool": true, "bools": false, "array": [1, "a"], "number": 1.5, "string": "s", "null": null}`,
				`{"any": "a", "object": {"a": 1}}`,
			},
			reject: []string{
				`{"any": 1, "bool": 1}`, `{"any": 1, "bools": 1}`, `{"any": 1, "array": {}}`, `{"any": 1, "number": "1"}`,
				`{"any": 1, "string": 1}`, `{"any": 1, "null": 1}`, `{"any": 1, "bool": null}`,
				`{"any": 1, "gone": 1}`,
			},
		},
		{
			// A discriminator doesn't tell apart objects and the values of a type between them
			name: "taggedbeside",
			types: []convert.NamedType{
				named("Schema", model.Union(
					object(prop("kind", lit("a"), false)), ref("Maybe"),
					object(prop("kind", lit("b"), false), prop("n", model.NumberType, false)),
				)),
				named("Maybe", model.Union(object(prop("kind", lit("c"), false)), model.NullType)),
			},
			accept: []string{`{"kind": "a"}`, `{"kind": "b", "n": 1}`, `{"kind": "c"}`, `null`},
			reject: []string{`{"kind": "d"}`, `{"kind": "a", "n": 1}`, `{"kind": "b", "n": null}`},
		},
	}
}

// An object that extends a $ref to a type of several kinds is of only its objects, and one no value fits is any value,
// which a union wraps.
func mixedReferenceCases() []testCase {
	extended := func(base string) *model.Type {
		return model.Intersection(ref(base), openObject(model.UnknownType, prop("id", model.StringType, false)))
	}

	return []testCase{
		{
			name: "mixedreference",
			types: []convert.NamedType{
				named("Schema", object(prop("a", model.Union(ref("Extended"), model.StringType), false))),
				named("Extended", extended("Mixed")),
				named("Mixed", model.Union(
					model.StringType, model.Array(model.StringType),
					openObject(model.UnknownType, prop("n", model.NumberType, true)), ref("Anything"),
				)),
				named("Anything", model.Union(model.NullType, model.ObjectType, ref("Extended"))),
			},
			accept: []string{`{"a": {"id": "x", "n": 1, "o": true}}`, `{"a": "s"}`},
			reject: []string{`{"a": {"id": 1}}`, `{"a": 1}`, `{"a": {"n": 1}, "b": 1}`},
		},
		{
			name: "impossiblereference",
			types: []convert.NamedType{
				named("Schema", object(prop("a", model.Union(ref("Extended"), model.StringType), false))),
				named("Extended", extended("Text")),
				named("Text", model.StringType),
			},
			accept: []string{`{"a": "s"}`},
			reject: nil,
		},
	}
}

// Objects merged into one struct: a property only some members of a union declare, which the others allow as any
// other key, and a closed part of an intersection, which closes it.
func shapeCases() []testCase {
	return []testCase{
		{
			// Without "card", as `dependentSchemas` allows, "cvv" is any other key of the open object
			name: "lackingproperty",
			types: []convert.NamedType{named("Schema", model.Intersection(
				openObject(model.UnknownType, prop("card", model.StringType, true)),
				model.Union(
					openObject(model.UnknownType, prop("card", model.NeverType, true)),
					openObject(model.UnknownType, prop("cvv", model.NumberType, false)),
				),
			))},
			accept: []string{`{"card": "c", "cvv": 1}`, `{"cvv": "x"}`},
			reject: []string{`{"card": 1}`},
		},
		{
			// A closed part closes the intersection, though its other parts are open
			name: "closedpart",
			types: []convert.NamedType{named("Schema", model.Intersection(
				object(prop("card", model.StringType, true), prop("cvv", model.NumberType, true)),
				model.Union(
					openObject(model.UnknownType, prop("card", model.NeverType, true)),
					openObject(model.UnknownType, prop("cvv", model.NumberType, false)),
				),
			))},
			accept: []string{`{"card": "c", "cvv": 1}`, `{}`},
			reject: []string{`{"z": 1}`},
		},
	}
}

// A key that differs from a field's only in case is another key, as JSON Schema reads it: an additional property, or
// a field of its own, never the field's value. A key with no letter that has another case is read as encoding/json
// reads it.
func caseCases() []testCase {
	return []testCase{
		{
			name: "caseopen",
			types: []convert.NamedType{named("Schema", openObject(model.NumberType,
				prop("a", model.StringType, true), prop("k", model.StringType, true), prop("1", model.NullType, true),
			))},
			accept: []string{`{"a": "x", "A": 1}`, `{"A": 1, "a": "x"}`, `{"K": 2, "K": 3, "k": "y"}`, `{"1": null}`},
			reject: []string{`{"A": "x"}`, `{"a": 1}`},
		},
		{
			name: "caseclosed",
			types: []convert.NamedType{named("Schema", object(
				prop("a", model.StringType, true), prop("A", model.NumberType, true),
			))},
			accept: []string{`{"a": "x", "A": 1}`, `{"A": 1}`, `{}`},
			reject: []string{`{"a": 1}`, `"a"`},
		},
		{
			// A closed struct holds no key its fields don't declare, such as one that only differs from one in case
			name: "closedkeys",
			types: []convert.NamedType{named("Schema", object(
				prop("a", model.StringType, true), prop("a,b", model.NumberType, true),
			))},
			accept: []string{`{"a": "x", "a,b": 1}`, `{}`},
			reject: []string{`{"z": 1}`, `{"A": "x"}`, `{"a": "x", "b": 1}`},
		},
		{
			name:   "nokeys",
			types:  []convert.NamedType{named("Schema", object())},
			accept: []string{`{}`},
			reject: []string{`{"a": 1}`, `[]`},
		},
		{
			// An index of never types no other key, but a value may have one, as the parts of an operation's input
			name: "untypedkeys",
			types: []convert.NamedType{named("Schema", model.Object(
				[]model.Property{prop("a", model.StringType, true)},
				[]model.Index{{Key: model.StringType, Value: model.NeverType}},
			))},
			accept: []string{`{"a": "x"}`},
			reject: []string{`{"a": 1}`},
		},
		{
			name:   "nocase",
			types:  []convert.NamedType{named("Schema", object(prop("1", model.StringType, false)))},
			accept: []string{`{"1": "x"}`},
			reject: []string{`{"1": 1}`},
		},
		{
			name:   "nocaseopen",
			types:  []convert.NamedType{named("Schema", openObject(model.NumberType, prop("1", model.StringType, true)))},
			accept: []string{`{"1": "x", "2": 3}`},
			reject: []string{`{"2": "x"}`},
		},
	}
}

// compile generates a case's types and type checks them.
func compile(t *testing.T, schemaTypes []convert.NamedType) (*types.Package, *ast.File) {
	t.Helper()

	output, err := golang.Generate(schemaTypes, "schema")
	if err != nil {
		t.Fatal(err)
	}

	fset := token.NewFileSet()

	file, err := parser.ParseFile(fset, "schema.go", output.Source, parser.ParseComments)
	if err != nil {
		t.Fatal(err)
	}

	config := types.Config{Importer: importer.ForCompiler(fset, "source", nil)} //nolint:exhaustruct_v5 // Defaults

	pkg, err := config.Check("schema", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatalf("%v\n%s", err, output.Source)
	}

	return pkg, file
}

func typeString(pkg *types.Package, typ types.Type) string {
	return types.TypeString(typ, func(other *types.Package) string {
		if other == pkg {
			return ""
		}

		return other.Name()
	})
}

// aliasOf returns the type an alias names, or nothing if not an alias.
func aliasOf(pkg *types.Package, object *types.TypeName) string {
	if alias, ok := object.Type().(*types.Alias); ok {
		return typeString(pkg, alias.Rhs())
	}

	return ""
}

func lookup(t *testing.T, pkg *types.Package, name string) *types.TypeName {
	t.Helper()

	object, ok := pkg.Scope().Lookup(name).(*types.TypeName)
	if !ok {
		t.Fatalf("no type %s", name)
	}

	return object
}

// fields returns the types of a struct's fields, by name.
func fields(t *testing.T, pkg *types.Package, name string) map[string]string {
	t.Helper()

	structure, ok := lookup(t, pkg, name).Type().Underlying().(*types.Struct)
	if !ok {
		t.Fatalf("%s is not a struct", name)
	}

	result := map[string]string{}
	for field := range structure.Fields() {
		result[field.Name()] = typeString(pkg, field.Type())
	}

	return result
}

func expectFields(t *testing.T, got, expected map[string]string) {
	t.Helper()

	for name, goType := range expected {
		if got[name] != goType {
			t.Errorf("field %s: got %q, expected %q", name, got[name], goType)
		}
	}

	if len(got) != len(expected) {
		t.Errorf("got fields %v", got)
	}
}

func TestObjectFields(t *testing.T) {
	t.Parallel()

	pkg, file := compile(t, objectCase().types)

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{
		"Name":                 "string",
		"Nick":                 "*string",
		"Note":                 "Optional[*string]",
		"Meta":                 "json.RawMessage",
		"Friend":               "MaybeFriend",
		"MarshalJSON2":         "int64",
		"AB":                   "bool",
		"AB2":                  "*string",
		"F1x":                  "Null",
		"F\u540d":              "*map[string]json.RawMessage",
		"AdditionalProperties": "map[string]float64",
	})

	if got := aliasOf(pkg, lookup(t, pkg, "MaybeFriend")); got != "*Friend" {
		t.Errorf("MaybeFriend is %s", got)
	}

	var comments strings.Builder
	for _, group := range file.Comments {
		comments.WriteString(group.Text())
	}

	for _, text := range []string{"A title", "A description.", "format: email", "Deprecated: the schema is deprecated."} {
		if !strings.Contains(comments.String(), text) {
			t.Errorf("no comment %q", text)
		}
	}
}

// Text of a schema can't change how Go reads the file: gofmt makes a `+build` comment a constraint of the file, and Go
// source can't hold a NUL or a byte order mark.
func TestDocumentationIsOnlyText(t *testing.T) {
	t.Parallel()

	schema := named("Schema", object())
	schema.Doc = &model.Doc{
		Title: "\uFEFFa\x00b", Description: "Text\n+build ignore\n  +build !linux\n+builder\ngo:build ignore",
		Tags: []model.Tag{{Name: "default", Text: "\"\uFEFF\""}}, Deprecated: false,
	}

	_, file := compile(t, []convert.NamedType{schema})

	for _, group := range file.Comments {
		for _, comment := range group.List {
			if constraint.IsPlusBuild(comment.Text) || constraint.IsGoBuild(comment.Text) {
				t.Errorf("%s constrains the build", comment.Text)
			}
		}
	}

	if text := file.Comments[1].Text(); !strings.Contains(text, "a\uFFFDb") || !strings.Contains(text, `\+build ignore`) {
		t.Errorf("lost text: %s", text)
	}
}

func TestNamedTypes(t *testing.T) {
	t.Parallel()

	pkg, _ := compile(t, namedCase().types)

	for name, expected := range map[string]string{
		"Anything": "json.RawMessage", "Nothing": "Never", "Nil": "Null", "NullBoth": "Null", "Raw": "json.RawMessage",
		"MaybeText": "*string", "Alias": "Text",
	} {
		object := lookup(t, pkg, name)
		if got := aliasOf(pkg, object); got != expected {
			t.Errorf("%s: got alias of %q, expected an alias of %s", name, got, expected)
		}
	}

	for name, expected := range map[string]string{
		"Text": "string", "Count": "int64", "Yes": "bool", "Half": "float64", "Choice": "string", "Only": "string",
		"Prefixed": "string", "Both": "string", "NumberBoth": "int64", "BoolBoth": "bool", "List": "[]json.RawMessage",
	} {
		object := lookup(t, pkg, name)
		if got := typeString(pkg, object.Type().Underlying()); object.IsAlias() || got != expected {
			t.Errorf("%s: got alias %t of %s, expected a defined type of %s", name, object.IsAlias(), got, expected)
		}
	}

	schema := fields(t, pkg, "Schema")
	for name, expected := range map[string]string{"M": "map[string]int64", "Mt": "MaybeText", "En": "SchemaEn"} {
		if schema[name] != expected {
			t.Errorf("field %s: got %q, expected %q", name, schema[name], expected)
		}
	}

	expectFields(t, fields(t, pkg, "Loop"), map[string]string{"X": "*float64", "Y": "*float64"})
	expectFields(t, fields(t, pkg, "SchemaExtra"), map[string]string{"AdditionalProperties": "map[string]float64"})
	expectFields(t, fields(t, pkg, "SchemaEither"), map[string]string{
		"A": "float64", "B": "*SchemaEitherB", "C": "*float64",
	})
	expectFields(t, fields(t, pkg, "SchemaAnyObject"), map[string]string{
		"X": "*float64", "Y": "*float64", "AdditionalProperties": "map[string]json.RawMessage",
	})
	expectFields(t, fields(t, pkg, "SchemaEmpty"), map[string]string{})
}

func TestRecursiveFields(t *testing.T) {
	t.Parallel()

	pkg, _ := compile(t, []convert.NamedType{
		named("Schema", object(
			prop("self", ref("Schema"), false), prop("pair", ref("Pair"), false),
			prop("nested", object(prop("back", ref("Schema"), false)), false), prop("leaf", ref("Leaf"), false),
			prop("alias", ref("SchemaAlias"), false), prop("items", model.Array(ref("Schema")), false),
		)),
		named("Pair", model.Tuple([]model.Element{element(ref("Schema"), false)}, nil)),
		named("Leaf", object(prop("n", model.NumberType, false))),
		named("SchemaAlias", ref("Schema")),
		named("A", object(prop("b", ref("B"), false), prop("leaf", ref("Leaf"), false))),
		named("B", object(prop("a", ref("A"), false))),
	})

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{
		"Self": "*Schema", "Pair": "*Pair", "Nested": "SchemaNested", "Leaf": "Leaf", "Alias": "*Schema",
		"Items": "[]Schema",
	})
	expectFields(t, fields(t, pkg, "SchemaNested"), map[string]string{"Back": "*Schema"})
	expectFields(t, fields(t, pkg, "Pair"), map[string]string{"Item0": "*Schema"})
	expectFields(t, fields(t, pkg, "A"), map[string]string{"B": "*B", "Leaf": "Leaf"})
	expectFields(t, fields(t, pkg, "B"), map[string]string{"A": "*A"})
}

// A named type closed to its own keys closes the intersection it is part of, as its object would, and one of an
// intersection with a closed part closes the intersection it is in.
func TestClosedReferences(t *testing.T) {
	t.Parallel()

	closed := model.Closed([]model.Property{prop("a", model.NumberType, true)}, []model.Index{
		{Key: model.Template([]model.TemplatePart{{Text: "x-", IsString: false}, {Text: "", IsString: true}}), Value: model.NumberType},
	}, model.ClosureOwn)
	pkg, _ := compile(t, []convert.NamedType{
		named("Closed", closed),
		named("Inner", model.Intersection(ref("Closed"), object(prop("a", model.NumberType, true)))),
		named("Schema", model.Intersection(
			ref("Closed"), openObject(model.UnknownType, prop("b", model.NumberType, false), prop("c", model.NumberType, true)),
		)),
		named("Outer", model.Intersection(ref("Inner"), openObject(model.UnknownType, prop("d", model.NumberType, true)))),
		named("Merged", model.Intersection(model.NullType, ref("Merged"))),
		named("Holder", object(prop("merged", ref("Merged"), true))),
	})

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{
		"A": "*float64", "B": "Never", "AdditionalProperties": "map[string]float64",
	})
	expectFields(t, fields(t, pkg, "Outer"), map[string]string{"A": "*float64"})
	expectFields(t, fields(t, pkg, "Holder"), map[string]string{"Merged": "*Merged"})
}

func TestUnionConstants(t *testing.T) {
	t.Parallel()

	cases := map[string]testCase{}
	for _, item := range unionCases() {
		cases[item.name] = item
	}

	literals, _ := compile(t, cases["literals"].types)
	enums, _ := compile(t, cases["enums"].types)
	numbers, _ := compile(t, cases["numberenums"].types)
	booleans, _ := compile(t, cases["booleans"].types)

	for pkg, constants := range map[*types.Package][]string{
		literals: {"SchemaStringX", "SchemaStringY", "SchemaNumber1", "SchemaNumberMinus1Point5", "SchemaNumber1E21"},
		enums:    {"SchemaA", "SchemaB", "SchemaEmpty"},
		numbers:  {"Schema2", "SchemaMinus0Point5"},
	} {
		for _, name := range constants {
			if _, ok := pkg.Scope().Lookup(name).(*types.Const); !ok {
				t.Errorf("no constant %s", name)
			}
		}
	}

	for pkg, underlying := range map[*types.Package]map[string]string{
		literals: {"SchemaBoolean": "bool"},
		numbers:  {"Schema": "float64"},
		booleans: {"Schema": "bool"},
	} {
		for name, expected := range underlying {
			if got := typeString(pkg, lookup(t, pkg, name).Type().Underlying()); got != expected {
				t.Errorf("%s is %s, expected %s", name, got, expected)
			}
		}
	}
}

func TestGenerateFails(t *testing.T) {
	t.Parallel()

	if _, err := golang.Generate(objectCase().types, "1"); err == nil {
		t.Fatal("generated an invalid package name")
	}
}

// A type of a document never takes a name the generated helpers declare, so each has to be reserved.
func TestHelperNamesAreReserved(t *testing.T) {
	t.Parallel()

	// Types that use every exported helper
	pkg, _ := compile(t, []convert.NamedType{named("Schema", object(
		prop("a", model.Union(model.StringType, model.NullType), true), prop("b", model.NullType, false),
		prop("c", model.Array(model.NeverType), false),
	))})

	exported := slices.DeleteFunc(pkg.Scope().Names(), func(name string) bool {
		return name == "Schema" || !token.IsExported(name)
	})
	if !slices.Equal(exported, convert.HelperNames) {
		t.Errorf("the helpers declare %v, but %v are reserved", exported, convert.HelperNames)
	}
}

// A nullable type that leads back to itself is written as what it stands for wherever a type refers to it, as Go has no
// recursive alias, and what isn't null has a name of its own.
func TestRecursiveAliases(t *testing.T) {
	t.Parallel()

	pkg, _ := compile(t, []convert.NamedType{
		named("Book", object(prop("category", ref("Category"), true), prop("list", ref("List"), false))),
		named("Category", model.Union(object(prop("parent", ref("Category"), true)), model.NullType)),
		named("List", model.Union(model.Array(ref("List")), model.NullType)),
	})

	expectFields(t, fields(t, pkg, "Book"), map[string]string{"Category": "Optional[*CategoryValue]", "List": "*ListValue"})
	expectFields(t, fields(t, pkg, "CategoryValue"), map[string]string{"Parent": "Optional[*CategoryValue]"})

	if got := aliasOf(pkg, lookup(t, pkg, "Category")); got != "*CategoryValue" {
		t.Errorf("Category is %s", got)
	}
}

// An optional property of a union that is null only through a named type keeps a null apart from no property.
func TestOptionalNullByReference(t *testing.T) {
	t.Parallel()

	pkg, _ := compile(t, []convert.NamedType{
		named("Schema", object(prop("a", model.Union(ref("Maybe"), model.StringType), true), prop("b", ref("Either"), true))),
		named("Maybe", model.Union(model.NumberType, model.NullType)),
		named("Either", model.Union(ref("Maybe"), ref("Either"), model.StringType)),
	})

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{"A": "Optional[SchemaA]", "B": "Optional[Either]"})
}

// A nullable type narrowed beside a $ref to it is a pointer, as one without the $ref is.
func TestNullByIntersection(t *testing.T) {
	t.Parallel()

	narrowed := model.Intersection(ref("Maybe"), model.Union(model.StringType, model.NullType))
	pkg, _ := compile(t, []convert.NamedType{
		named("Schema", object(prop("a", narrowed, false), prop("b", narrowed, true))),
		named("Maybe", model.Union(model.StringType, model.NullType)),
		named("Narrowed", narrowed),
	})

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{"A": "*string", "B": "Optional[*string]"})
}

func TestIdentifier(t *testing.T) {
	t.Parallel()

	for text, expected := range map[string]string{
		"": "Field", "--": "Field", "good-boy": "GoodBoy", "goodBoy": "GoodBoy", "user_id": "UserID", "1x": "F1x",
		"\u540d\u524d": "F\u540d\u524d", "url": "URL", "HTTPServer": "HTTPServer",
	} {
		if got := golang.Identifier(text, "Field"); got != expected {
			t.Errorf("%q: got %s, expected %s", text, got, expected)
		}
	}
}

// The harness reads each value into a case's Schema type, printing a line for each accepted value that isn't written
// back as the same JSON, and each rejected value that is read.
const harness = `package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math/big"
	"reflect"
{{imports}})

// exact is a JSON value, its numbers with every digit.
func exact(data []byte) any {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var value any
	_ = decoder.Decode(&value)
	return exactNumbers(value)
}

func exactNumbers(value any) any {
	switch value := value.(type) {
	case json.Number:
		number, _ := new(big.Rat).SetString(value.String())
		return "number " + number.String()
	case []any:
		for i, item := range value {
			value[i] = exactNumbers(item)
		}
	case map[string]any:
		for key, item := range value {
			value[key] = exactNumbers(item)
		}
	}
	return value
}

func check[T any](name string, accept, reject []string) {
	for _, sample := range accept {
		var value T
		if err := json.Unmarshal([]byte(sample), &value); err != nil {
			fmt.Printf("%s: %s: %v\n", name, sample, err)
			continue
		}
		out, err := json.Marshal(value)
		if err != nil || !reflect.DeepEqual(exact([]byte(sample)), exact(out)) {
			fmt.Printf("%s: %s came back as %s (%v)\n", name, sample, out, err)
		}
	}
	for _, sample := range reject {
		var value T
		if err := json.Unmarshal([]byte(sample), &value); err == nil {
			fmt.Printf("%s: read %s\n", name, sample)
		}
	}
}

func main() {
{{calls}}}
`

// A part that holds itself, such as a property `{"$ref": "#", "type": "object"}`, whose struct merges the root's
// properties and so has the property again, refers to its own type, held by pointer where it is required.
func TestPartHoldingItself(t *testing.T) {
	t.Parallel()

	self := model.Intersection(object(), ref("Schema"))
	pkg, _ := compile(t, []convert.NamedType{
		named("Schema", object(prop("optional", self, true), prop("required", self, false))),
	})

	expectFields(t, fields(t, pkg, "Schema"), map[string]string{
		"Optional": "*SchemaOptional", "Required": "SchemaRequired",
	})
	expectFields(t, fields(t, pkg, "SchemaOptional"), map[string]string{
		"Optional": "*SchemaOptional", "Required": "*SchemaOptional",
	})
	expectFields(t, fields(t, pkg, "SchemaRequired"), map[string]string{
		"Optional": "*SchemaRequired", "Required": "*SchemaRequired",
	})
}

func TestGeneratedJSON(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()

	var imports, calls strings.Builder

	for _, item := range allCases() {
		output, err := golang.Generate(item.types, item.name)
		if err != nil {
			t.Fatal(err)
		}

		writeFile(t, filepath.Join(dir, item.name, "schema.go"), output.Source)

		imports.WriteString("\t\"harness/" + item.name + "\"\n")
		calls.WriteString("\tcheck[" + item.name + ".Schema](\"" + item.name + "\", " + goStrings(item.accept) + ", " +
			goStrings(item.reject) + ")\n")
	}

	if output := runHarness(t, dir, strings.NewReplacer(
		"{{imports}}", imports.String(), "{{calls}}", calls.String()).Replace(harness)); output != "" {
		t.Fatal(output)
	}
}

// misfitHarness prints the error of each value.
const misfitHarness = `package main

import (
	"encoding/json"
	"fmt"
	"harness/schema"
)

func main() {
	for _, sample := range {{samples}} {
		var value schema.Schema
		fmt.Println(json.Unmarshal([]byte(sample), &value))
	}
}
`

// A value no variant holds fails with where it differs from the variant declaring most of its keys.
func TestUnionErrors(t *testing.T) {
	t.Parallel()

	inner := openObject(model.IntegerType, prop("a/b", model.BooleanType, true), prop("n", model.NumberType, true))

	output, err := golang.Generate([]convert.NamedType{named("Schema", model.Union(
		object(prop("a", model.Array(inner), false)),
		object(prop("a", model.Tuple([]model.Element{element(model.NullType, false)}, nil), false), prop("b", lit("x"), false)),
		model.Array(model.StringType), model.Array(openObject(model.NullType)),
	))}, "schema")
	if err != nil {
		t.Fatal(err)
	}

	cases := [][2]string{
		{`{"a": 1}`, `#/a is a number, not an array`},
		{`{"a": [{"a/b": "s"}]}`, `#/a/0/a~1b is a string, not a boolean`},
		{`{"a": [{"z": 1.5}]}`, `#/a/0/z is not an int64`},
		{`{"a": [{"n": 1e999}]}`, `#/a/0/n is out of the range of a float64`},
		{`{"b": "x"}`, `# has no "a"`},
		{`{"a": [], "z": 1, "y": 1}`, `# has the unknown property "y"`},
		{`{"a": [null], "b": "z"}`, `#/b is not one of the values of the schema`},
		{`{"a": [], "b": "x"}`, `#/a has too few items`},
		{`{"a": [null, null], "b": "x"}`, `#/a has too many items`},
		{`[true]`, `#/0 is a boolean, not a string`},
		{`[[]]`, `#/0 is an array, not a string`},
		{`["a", {}]`, `#/1 is an object, not a string`},
		{`[null]`, `#/0 is null, not a string`},
	}

	samples := make([]string, len(cases))

	var expected strings.Builder

	for i, item := range cases {
		samples[i] = item[0]

		expected.WriteString("genever: no variant of Schema holds the value: " + item[1] + "\n")
	}

	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "schema", "schema.go"), output.Source)

	if got := runHarness(t, dir, strings.ReplaceAll(misfitHarness, "{{samples}}", goStrings(samples))); got != expected.String() {
		t.Errorf("got\n%s", got)
	}
}

// runHarness runs a program in a directory with the generated packages it imports, and returns its output.
func runHarness(t *testing.T, dir, program string) string {
	t.Helper()

	writeFile(t, filepath.Join(dir, "go.mod"), []byte("module harness\n\ngo 1.24\n"))
	writeFile(t, filepath.Join(dir, "main.go"), []byte(program))

	command := exec.CommandContext(t.Context(), "go", "run", ".")
	command.Dir = dir

	output, err := command.CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, output)
	}

	return string(output)
}

// goStrings writes strings as a Go slice literal.
func goStrings(items []string) string {
	quoted := make([]string, len(items))
	for i, item := range items {
		quoted[i] = strconv.Quote(item)
	}

	return "[]string{" + strings.Join(quoted, ", ") + "}"
}

func writeFile(t *testing.T, name string, data []byte) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(name), 0o750); err != nil {
		t.Fatal(err)
	}

	if err := os.WriteFile(name, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

// Names are the types and fields with a pointer, at their offsets in the source.
func TestNames(t *testing.T) {
	t.Parallel()

	field := prop("body", model.StringType, false)
	field.Pointer = "#/$defs/Note/properties/body"
	note := named("Note", object(field, prop("other", model.StringType, false)))
	note.Pointer = "#/$defs/Note"

	output, err := golang.Generate([]convert.NamedType{note, named("Other", model.StringType)}, "schema")
	if err != nil {
		t.Fatal(err)
	}

	if len(output.Names) != 2 {
		t.Fatalf("got %+v", output.Names)
	}

	for _, name := range output.Names {
		if at := string(output.Source[name.Offset : name.Offset+len(name.Name)]); at != name.Name {
			t.Errorf("%s at %d is %q", name.Name, name.Offset, at)
		}
	}
}
