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
