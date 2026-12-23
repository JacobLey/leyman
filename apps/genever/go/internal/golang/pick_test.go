package golang_test

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/golang"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// A value of a union that holds itself is compared with each variant once a level. Were each level to try the next in
// every variant, this many levels would never finish: 2^200 of them.
func TestDeepUnion(t *testing.T) {
	t.Parallel()

	const depth = 200

	output, err := golang.Generate([]convert.NamedType{named("Schema", model.Union(
		object(prop("x", ref("Schema"), true), prop("y", model.StringType, false)),
		object(prop("x", ref("Schema"), true), prop("y", model.NumberType, false)),
	))}, "schema")
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "schema", "schema.go"), output.Source)

	nested := func(innermost string) string {
		return strings.Repeat(`{"y":1,"x":`, depth) + innermost + strings.Repeat("}", depth)
	}
	samples := goStrings([]string{nested(`{"y":"a"}`), nested(`{"y":null}`)})
	expected := "<nil>\ngenever: no variant of Schema holds the value: #" + strings.Repeat("/x", depth) +
		"/y is null, not a string\n"

	if got := runHarness(t, dir, strings.ReplaceAll(misfitHarness, "{{samples}}", samples)); got != expected {
		t.Errorf("got\n%s", got)
	}
}

// marshalHarness prints the JSON of Go values, or the error of one that has none.
const marshalHarness = `package main

import (
	"encoding/json"
	"errors"
	"fmt"
	. "harness/schema"
)

func main() {
	var items []string
	var keys map[string]float64
	for _, value := range []any{
		Schema{},
		Schema{Tuple: SchemaTuple{Item0: []string{"a"}, Rest: []Tags{nil}}, Either: &SchemaEither{Value: SchemaEitherArray(nil)}},
		Lists{Optional: &items, Nullable: &keys},
		Tags(nil),
		SchemaEither{},
		Extra{A: "a", AdditionalProperties: map[string]string{"b": "b"}},
		Extra{A: "a", AdditionalProperties: map[string]string{"b": "b", "a": "again"}},
	} {
		text, err := json.Marshal(value)
		fmt.Println(string(text), errors.Unwrap(err))
	}
}
`

// A nil slice or map is an empty one where the schema has no null, and what no value of the schema can be fails.
func TestUnsetValues(t *testing.T) {
	t.Parallel()

	output, err := golang.Generate([]convert.NamedType{
		named("Schema", object(
			prop("tags", model.Array(model.StringType), false), prop("named", ref("Tags"), false),
			prop("map", openObject(model.NumberType), false),
			prop("tuple", model.Tuple([]model.Element{element(model.Array(model.StringType), false)}, ref("Tags")), false),
			prop("either", model.Union(model.Array(model.NumberType), model.StringType), true),
		)),
		named("Lists", object(
			prop("optional", model.Array(model.StringType), true),
			prop("nullable", model.Union(openObject(model.NumberType), model.NullType), false),
			prop("null", model.Union(model.Array(model.StringType), model.NullType), false),
		)),
		named("Tags", model.Array(model.StringType)),
		named("Extra", openObject(model.StringType, prop("a", model.StringType, false))),
	}, "schema")
	if err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	writeFile(t, filepath.Join(dir, "schema", "schema.go"), output.Source)

	expected := `{"tags":[],"named":[],"map":{},"tuple":[[]]} <nil>
{"tags":[],"named":[],"map":{},"tuple":[["a"],[]],"either":[]} <nil>
{"optional":[],"nullable":{},"null":null} <nil>
[] <nil>
 genever: SchemaEither has no value
{"a":"a","b":"b"} <nil>
 genever: additional property "a" is declared by a field
`
	if got := runHarness(t, dir, marshalHarness); got != expected {
		t.Errorf("got\n%s", got)
	}
}
