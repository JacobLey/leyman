package comparison

import (
	"bytes"
	"encoding/json"
	"errors"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/iotest"

	genever "github.com/JacobLey/leyman/apps/genever/go"
)

// swapGenerate has genever-go answer every schema with fake, until the test ends.
func swapGenerate(t *testing.T, fake func(schema []byte, options genever.Options) ([]byte, error)) {
	t.Helper()

	original := generate

	t.Cleanup(func() { generate = original })

	generate = fake
}

// ServeGenerate answers each line with genever-go's result, in order: its kind and pointer, as the TypeScript genever
// names them.
func TestServeGenerate(t *testing.T) {
	t.Parallel()

	input := strings.Join([]string{
		`{"schema":{"type":"string"}}`,
		`{"schema":{"type":"date"},"strict":true}`,
		`{"schema":{"type":"string","foo":1},"strict":true}`,
		`{"schema":{"$dynamicRef":"#a"}}`,
		`{"schema":{"$ref":"other.json"}}`,
		`{"schema":{"type":"object","nullable":true},"openApi30":true,"strict":true}`,
	}, "\n")

	var output bytes.Buffer
	if err := ServeGenerate(strings.NewReader(input), &output); err != nil {
		t.Fatal(err)
	}

	var kinds []string

	for line := range strings.Lines(output.String()) {
		var result GenerateResult
		if err := json.Unmarshal([]byte(line), &result); err != nil {
			t.Fatal(err)
		}

		kinds = append(kinds, result.Kind+" "+result.Pointer)
	}

	expected := []string{"ok ", "invalid #/type", "strict #/foo", "unsupported #/$dynamicRef", "unsupported #/$ref", "ok "}
	if !slices.Equal(kinds, expected) {
		t.Errorf("got %q", kinds)
	}
}

// A case that isn't JSON, or input or output that fails, ends the server with an error.
func TestServeGenerateErrors(t *testing.T) {
	t.Parallel()

	for _, input := range []string{"{", `{"schema":{}}`} {
		if err := ServeGenerate(strings.NewReader(input), &failingWriter{err: errFailing}); err == nil {
			t.Errorf("%s: expected an error", input)
		}
	}

	if err := ServeGenerate(iotest.ErrReader(errFailing), new(bytes.Buffer)); !errors.Is(err, errFailing) {
		t.Errorf("got %v", err)
	}
}

// A result longer than the output's buffer fails as it is written, not when flushed.
//
//nolint:paralleltest // It swaps generate
func TestServeGenerateLongResult(t *testing.T) {
	swapGenerate(t, func([]byte, genever.Options) ([]byte, error) {
		return nil, errors.New(strings.Repeat("a", 5000)) //nolint:err113 // Only its length matters
	})

	if err := ServeGenerate(strings.NewReader(`{"schema":{}}`), &failingWriter{err: errFailing}); !errors.Is(err, errFailing) {
		t.Errorf("got %v", err)
	}
}

// errFailing is the error of input or output that fails.
var errFailing = errors.New("failing")

// failingWriter fails every write.
type failingWriter struct {
	err error
}

func (w *failingWriter) Write([]byte) (int, error) {
	return 0, w.err
}

// Input that isn't JSON is a syntax error, and a panic is answered rather than ending the server.
//
//nolint:paralleltest // It swaps generate
func TestGenerateOneSyntaxAndPanic(t *testing.T) {
	if result := generateOne(GenerateCase{Schema: json.RawMessage("{"), OpenAPI30: false, Strict: false}); result.Kind !=
		"syntax" {
		t.Errorf("got %+v", result)
	}

	swapGenerate(t, func([]byte, genever.Options) ([]byte, error) { panic("boom") })

	result := generateOne(GenerateCase{Schema: json.RawMessage("{}"), OpenAPI30: false, Strict: false})
	if result.Kind != resultPanic || result.Message != "panicked: boom" {
		t.Errorf("got %+v", result)
	}
}

// Each case's values decode into its own types: held, rejected, or changed; a schema genever-go rejects is its error.
func TestDecodeBatch(t *testing.T) {
	t.Parallel()

	results, err := DecodeBatch(t.Context(), []DecodeCase{
		{Schema: json.RawMessage(`{"type":"object","properties":{"a":{"type":"string"}}}`), Values: []json.RawMessage{
			json.RawMessage(`{"a":"x","b":1}`), json.RawMessage(`{"a":1}`),
		}},
		{Schema: json.RawMessage(`{"type":"date"}`), Values: nil},
		{Schema: json.RawMessage(`{"type":"integer"}`), Values: []json.RawMessage{json.RawMessage(`1.0`)}},
	})
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(results[0].Outcomes, []string{"held", "rejected"}) {
		t.Errorf("got %+v", results[0])
	}

	if !strings.Contains(results[1].Error, "type") {
		t.Errorf("got %+v", results[1])
	}

	if !slices.Equal(results[2].Outcomes, []string{"rejected"}) {
		t.Errorf("got %+v", results[2])
	}
}

// A number that comes back rounded is changed, which reading both as a float64 would hide, however it is written.
func TestDecodeBatchComparesEveryDigit(t *testing.T) {
	t.Parallel()

	values := []json.RawMessage{
		json.RawMessage(`[9007199254740993]`), json.RawMessage(`[9007199254740992]`), json.RawMessage(`[1e20]`),
	}

	results, err := DecodeBatch(t.Context(), []DecodeCase{
		{Schema: json.RawMessage(`{"type":"array","items":{"type":"integer"}}`), Values: values[:2]},
		{Schema: json.RawMessage(`{"type":"array","items":{"type":"number"}}`), Values: values},
	})
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(results[0].Outcomes, []string{"held", "held"}) {
		t.Errorf("got %+v", results[0])
	}

	if !slices.Equal(results[1].Outcomes, []string{"changed", "held", "held"}) {
		t.Errorf("got %+v", results[1])
	}
}

// A case whose source doesn't build is left out, with its build errors, and the others still decode; a panic is the
// case's error.
//
//nolint:paralleltest // It swaps generate
func TestDecodeBatchIsolatesFailures(t *testing.T) {
	swapGenerate(t, func(schema []byte, options genever.Options) ([]byte, error) {
		switch string(schema) {
		case "1":
			return []byte("package " + options.Package + "\n\ntype Schema = int\n\nvar x int = \"\"\n"), nil
		case "2":
			panic("boom")
		default:
			return []byte("package " + options.Package + "\n\ntype Schema = int\n"), nil
		}
	})

	results, err := DecodeBatch(t.Context(), []DecodeCase{
		{Schema: json.RawMessage("0"), Values: []json.RawMessage{json.RawMessage("1"), json.RawMessage(`"a"`)}},
		{Schema: json.RawMessage("1"), Values: nil},
		{Schema: json.RawMessage("2"), Values: nil},
		{Schema: json.RawMessage("1"), Values: nil},
	})
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(results[0].Outcomes, []string{"held", "rejected"}) {
		t.Errorf("got %+v", results[0])
	}

	for _, index := range []int{1, 3} {
		if len(results[index].Build) == 0 || results[index].Outcomes != nil {
			t.Errorf("%d: got %+v", index, results[index])
		}
	}

	if results[2].Error != errPanicked.Error()+": boom" {
		t.Errorf("got %+v", results[2])
	}
}

// The harness failing for another reason than the generated source, such as a value that isn't JSON, a directory it
// can't make, or Go missing, fails the batch.
func TestDecodeBatchErrors(t *testing.T) {
	notJSON := []DecodeCase{{Schema: json.RawMessage("{}"), Values: []json.RawMessage{json.RawMessage("{")}}}
	if _, err := DecodeBatch(t.Context(), notJSON); err == nil {
		t.Error("expected an error for a value that isn't JSON")
	}

	valid := []DecodeCase{{Schema: json.RawMessage("{}"), Values: nil}}

	t.Run("no directory", func(t *testing.T) {
		t.Setenv("TMPDIR", filepath.Join(t.TempDir(), "missing"))

		if _, err := DecodeBatch(t.Context(), valid); err == nil {
			t.Error("expected an error")
		}
	})

	t.Run("no go", func(t *testing.T) {
		t.Setenv("PATH", "")

		if _, err := DecodeBatch(t.Context(), valid); !errors.Is(err, errHarness) {
			t.Errorf("got %v", err)
		}
	})
}
