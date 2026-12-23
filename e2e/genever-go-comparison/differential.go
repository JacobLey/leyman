package comparison

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"

	genever "github.com/JacobLey/leyman/apps/genever/go"
)

// The differential test of e2e/genever-comparison runs genever-go beside the TypeScript genever on generated schemas,
// through these two functions, and checks both reject the same schemas, in the same way, and that the types each
// writes hold the same values.

// GenerateCase is one schema the differential test generates from, with the options of both implementations.
type GenerateCase struct {
	Schema    json.RawMessage `json:"schema"`
	OpenAPI30 bool            `json:"openApi30"`
	Strict    bool            `json:"strict"`
}

// GenerateResult is how genever-go answered a case: Kind is "ok", the kind of its Error ("invalid", "strict",
// "unsupported" or "load"), "syntax" for input that isn't JSON, or "panic" (with the panic as Message).
type GenerateResult struct {
	Kind    string `json:"kind"`
	Pointer string `json:"pointer,omitempty"`
	Message string `json:"message,omitempty"`
}

// Kinds of GenerateResult beside the kinds of Error.
const (
	resultOK    = "ok"
	resultPanic = "panic"
)

// errorKinds names each kind of Error as the TypeScript genever's error classes do.
//
//nolint:gochecknoglobals // Never changed
var errorKinds = map[error]string{
	genever.ErrInvalidSchema: "invalid",
	genever.ErrStrictMode:    "strict",
	genever.ErrUnsupported:   "unsupported",
	genever.ErrLoad:          "load",
}

// generate is genever-go, swapped by tests for a source it doesn't write, or a panic.
var generate = genever.Generate //nolint:gochecknoglobals // Swapped by tests

// errPanicked is genever-go panicking.
var errPanicked = errors.New("panicked")

// safeGenerate runs genever-go, and returns a panic as errPanicked instead.
func safeGenerate(schema []byte, options genever.Options) ([]byte, error) {
	var (
		source []byte
		err    error
	)

	func() {
		defer func() {
			if recovered := recover(); recovered != nil {
				source, err = nil, fmt.Errorf("%w: %v", errPanicked, recovered)
			}
		}()

		source, err = generate(schema, options)
	}()

	return source, err
}

// generateOne runs genever-go on a case.
func generateOne(item GenerateCase) GenerateResult {
	_, err := safeGenerate(item.Schema, genever.Options{
		Name: "", Package: "", BaseURI: "", OpenAPI30: item.OpenAPI30, NoStrict: !item.Strict, ParameterDefaults: false,
	})
	if err == nil {
		return GenerateResult{Kind: resultOK, Pointer: "", Message: ""}
	}

	if errors.Is(err, errPanicked) {
		return GenerateResult{Kind: resultPanic, Pointer: "", Message: err.Error()}
	}

	geneverErr := new(genever.Error)
	if !errors.As(err, &geneverErr) {
		// Not a schema, so there is nowhere to point
		return GenerateResult{Kind: "syntax", Pointer: "", Message: err.Error()}
	}

	return GenerateResult{Kind: errorKinds[geneverErr.Kind], Pointer: geneverErr.Pointer, Message: err.Error()}
}

// maxCaseSize is the longest line ServeGenerate reads: a generated schema is small, but leave room for a large one.
const maxCaseSize = 1 << 26

// ServeGenerate reads one GenerateCase per line, and writes one GenerateResult per line, in order, flushing after
// each line it reads, until the input ends.
func ServeGenerate(input io.Reader, output io.Writer) error {
	scanner := bufio.NewScanner(input)
	scanner.Buffer(nil, maxCaseSize)

	writer := bufio.NewWriter(output)
	encoder := json.NewEncoder(writer)

	for scanner.Scan() {
		var item GenerateCase
		if err := json.Unmarshal(scanner.Bytes(), &item); err != nil {
			return fmt.Errorf("read a case: %w", err)
		}

		if err := encoder.Encode(generateOne(item)); err != nil {
			return fmt.Errorf("write a result: %w", err)
		}

		if err := writer.Flush(); err != nil {
			return fmt.Errorf("write a result: %w", err)
		}
	}

	if err := scanner.Err(); err != nil {
		return fmt.Errorf("read a case: %w", err)
	}

	return nil
}

// DecodeCase is a schema genever-go generates from without strict mode, and the JSON values to decode into its type.
type DecodeCase struct {
	Schema json.RawMessage   `json:"schema"`
	Values []json.RawMessage `json:"values"`
}

// DecodeResult is what happened to a case: Error when genever-go failed or panicked, Build when its source didn't
// build, and otherwise Outcomes, one per value, as the comparison's harness prints them: "held" (decoded and encoded
// back unchanged), "changed", "rejected" or "panicked".
type DecodeResult struct {
	Error    string   `json:"error,omitempty"`
	Build    []string `json:"build,omitempty"`
	Outcomes []string `json:"outcomes,omitempty"`
}

// decodeHarness decodes the values of each case into its package's Schema, and prints the outcomes of each, by case.
const decodeHarness = `package main

import (
	"bytes"
	"encoding/json"
	"math/big"
	"os"
	"reflect"
{{imports}})

func decode[T any](value json.RawMessage) (outcome string) {
	defer func() {
		if recover() != nil {
			outcome = "panicked"
		}
	}()

	var subject T
	if err := json.Unmarshal(value, &subject); err != nil {
		return "rejected"
	}

	encoded, err := json.Marshal(&subject)
	if err != nil {
		return "changed"
	}

	if !reflect.DeepEqual(exact(value), exact(encoded)) {
		return "changed"
	}

	return "held"
}

// exact reads a JSON value with every digit of its numbers, which a float64 would round.
func exact(data []byte) any {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var value any
	_ = decoder.Decode(&value)
	return exactNumbers(value)
}

// exactNumbers replaces the numbers in a value with fractions, so 1e2 and 100 are the same.
func exactNumbers(value any) any {
	switch value := value.(type) {
	case json.Number:
		number, _ := new(big.Rat).SetString(value.String())
		return "number " + number.String()
	case []any:
		for index, item := range value {
			value[index] = exactNumbers(item)
		}
	case map[string]any:
		for key, item := range value {
			value[key] = exactNumbers(item)
		}
	}
	return value
}

func each[T any](values []json.RawMessage) []string {
	outcomes := make([]string, len(values))
	for index, value := range values {
		outcomes[index] = decode[T](value)
	}
	return outcomes
}

func main() {
	var values map[string][]json.RawMessage
	data, _ := os.ReadFile("values.json")
	_ = json.Unmarshal(data, &values)
	outcomes := map[string][]string{}
{{calls}}	_ = json.NewEncoder(os.Stdout).Encode(outcomes)
}
`

// buildFailure is the line of `go run` naming a generated package that failed to build.
var buildFailure = regexp.MustCompile(`(?m)^# harness/(p\d+)$`)

// DecodeBatch generates each case's types into a package of its own, builds them all into one harness, and decodes each
// case's values. A case whose source doesn't build is left out of the harness, and reported with its build errors.
func DecodeBatch(ctx context.Context, cases []DecodeCase) ([]DecodeResult, error) {
	results := make([]DecodeResult, len(cases))
	sources := map[int][]byte{}

	for index, item := range cases {
		source, err := generatePackage(item.Schema, packageName(index))
		if err != nil {
			results[index].Error = err.Error()
		} else {
			sources[index] = source
		}
	}

	for len(sources) > 0 {
		failures, err := runDecodeHarness(ctx, cases, sources, results)
		if err != nil {
			return nil, err
		}

		if len(failures) == 0 {
			break
		}

		for index, lines := range failures {
			results[index].Build = lines

			delete(sources, index)
		}
	}

	return results, nil
}

func packageName(index int) string {
	return "p" + strconv.Itoa(index)
}

// generatePackage runs genever-go on a schema without strict mode, into a package.
func generatePackage(schema json.RawMessage, pkg string) ([]byte, error) {
	return safeGenerate(schema, genever.Options{
		Name: "", Package: pkg, BaseURI: "", OpenAPI30: false, NoStrict: true, ParameterDefaults: false,
	})
}

// runDecodeHarness builds the harness of the cases with sources and runs it, filling in each one's outcomes. When some
// packages don't build, it returns their build errors, by case, and fills in nothing.
func runDecodeHarness(
	ctx context.Context,
	cases []DecodeCase,
	sources map[int][]byte,
	results []DecodeResult,
) (map[int][]string, error) {
	var imports, calls strings.Builder

	values := map[string][]json.RawMessage{}
	files := map[string][]byte{"go.mod": []byte(harnessGoMod)}

	for _, index := range slices.Sorted(maps.Keys(sources)) {
		pkg := packageName(index)
		values[pkg] = cases[index].Values
		files[pkg+"/schema.go"] = sources[index]

		imports.WriteString("\t" + pkg + " \"harness/" + pkg + "\"\n")
		calls.WriteString("\toutcomes[\"" + pkg + "\"] = each[" + pkg + ".Schema](values[\"" + pkg + "\"])\n")
	}

	valuesJSON, err := json.Marshal(values)
	if err != nil {
		return nil, fmt.Errorf("write the values: %w", err)
	}

	files["values.json"] = valuesJSON
	files["main.go"] = []byte(strings.NewReplacer(
		"{{imports}}", imports.String(), "{{calls}}", calls.String()).Replace(decodeHarness))

	dir, err := harnessDir(files)
	if err != nil {
		return nil, err
	}

	defer func() { _ = os.RemoveAll(dir) }()

	var stdout, stderr bytes.Buffer

	command := exec.CommandContext(ctx, "go", "run", ".")
	command.Dir = dir
	command.Stdout = &stdout
	command.Stderr = &stderr

	if err := command.Run(); err != nil {
		failures := buildFailures(stderr.String())
		if len(failures) == 0 {
			return nil, fmt.Errorf("%w: %w: %s", errHarness, err, stderr.String())
		}

		return failures, nil
	}

	// The harness always prints them, as it is built from this source
	var outcomes map[string][]string

	_ = json.Unmarshal(stdout.Bytes(), &outcomes)

	for index := range sources {
		results[index].Outcomes = outcomes[packageName(index)]
	}

	return map[int][]string{}, nil
}

// buildFailures are the build errors of each generated package that failed to build, by case, from `go run`'s output.
func buildFailures(stderr string) map[int][]string {
	failures := map[int][]string{}
	locations := buildFailure.FindAllStringSubmatchIndex(stderr, -1)

	for position, location := range locations {
		end := len(stderr)
		if position+1 < len(locations) {
			end = locations[position+1][0]
		}

		index, _ := strconv.Atoi(stderr[location[2]+1 : location[3]])
		failures[index] = buildErrors(stderr[location[1]:end])
	}

	return failures
}
