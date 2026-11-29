package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	comparison "github.com/JacobLey/leyman/e2e/genever-go-comparison"
)

// writeCases writes cases to a file, and returns its path.
func writeCases(t *testing.T, data string) string {
	t.Helper()

	path := filepath.Join(t.TempDir(), "cases.json")
	if err := os.WriteFile(path, []byte(data), 0o600); err != nil {
		t.Fatal(err)
	}

	return path
}

// generate answers each line of stdin.
func TestGenerate(t *testing.T) {
	t.Parallel()

	var stdout, stderr bytes.Buffer
	if code := run(t.Context(), []string{"generate"}, strings.NewReader(`{"schema":true}`), &stdout,
		&stderr); code != 0 || stdout.String() != "{\"kind\":\"ok\"}\n" {
		t.Errorf("got %d, %q, %q", code, stdout.String(), stderr.String())
	}
}

// decode writes the result of each case in the file.
func TestDecode(t *testing.T) {
	t.Parallel()

	var stdout, stderr bytes.Buffer

	path := writeCases(t, `[{"schema":{"type":"string"},"values":["a",1]}]`)
	if code := run(t.Context(), []string{"decode", path}, nil, &stdout, &stderr); code != 0 {
		t.Fatalf("got %d, %q", code, stderr.String())
	}

	var results []comparison.DecodeResult
	if err := json.Unmarshal(stdout.Bytes(), &results); err != nil {
		t.Fatal(err)
	}

	if len(results) != 1 || strings.Join(results[0].Outcomes, ",") != "held,rejected" {
		t.Errorf("got %+v", results)
	}
}

// Other arguments, a file that can't be read or isn't cases, or a batch that fails, exit with 1, saying why.
func TestFails(t *testing.T) {
	t.Parallel()

	missing := filepath.Join(t.TempDir(), "missing.json")
	notCases := writeCases(t, `{}`)

	for _, args := range [][]string{nil, {"decode"}, {"decode", missing}, {"decode", notCases}} {
		var stdout, stderr bytes.Buffer
		if code := run(t.Context(), args, nil, &stdout, &stderr); code != 1 || stderr.Len() == 0 {
			t.Errorf("%q: got %d, %q", args, code, stderr.String())
		}
	}
}

// A batch that fails, here as its harness has no directory to be built in, exits with 1.
func TestDecodeFails(t *testing.T) {
	path := writeCases(t, `[{"schema":{},"values":[]}]`)
	t.Setenv("TMPDIR", filepath.Join(t.TempDir(), "missing"))

	var stdout, stderr bytes.Buffer
	if code := run(t.Context(), []string{"decode", path}, nil, &stdout, &stderr); code != 1 || stderr.Len() == 0 {
		t.Errorf("got %d, %q", code, stderr.String())
	}
}

// main runs the command, and exits with its code.
//
//nolint:paralleltest // It swaps exit
func TestMainExits(t *testing.T) {
	originalExit := exit

	t.Cleanup(func() { exit = originalExit })

	code := -1
	exit = func(c int) { code = c }

	main()

	if code != 1 {
		t.Errorf("got %d", code)
	}
}
