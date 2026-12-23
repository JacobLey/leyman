package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	genever "github.com/JacobLey/leyman/apps/genever/go"
)

// noEnv is an environment without variables.
func noEnv(string) string {
	return ""
}

// command runs the command, and returns its exit code and output.
func command(t *testing.T, getenv func(string) string, args ...string) (int, string, string) {
	t.Helper()

	var stdout, stderr bytes.Buffer

	code := run(t.Context(), args, &stdout, &stderr, getenv)

	return code, stdout.String(), stderr.String()
}

func writeSchema(t *testing.T, dir, name, content string) {
	t.Helper()

	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestGenerate(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	code, stdout, stderr := command(t, noEnv, "a.json", "--cwd", dir, "-o", "out/a.go", "--write", "--package", "api", "--signed")
	if code != 0 || strings.TrimSpace(stdout) != filepath.Join(dir, "out", "a.go") || stderr != "" {
		t.Fatalf("got %d, %q, %q", code, stdout, stderr)
	}

	source, err := os.ReadFile(filepath.Join(dir, "out", "a.go")) //nolint:gosec // The test's own file
	if err != nil || !bytes.Contains(source, []byte("package api")) {
		t.Fatalf("got %s, %v", source, err)
	}
}

// --output - prints what would be written, also in CI, and writes nothing.
func TestPrint(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	output := filepath.Join(t.TempDir(), "a.go")
	if code, _, stderr := command(t, noEnv, "a.json", "--cwd", dir, "-o", output, "--write"); code != 0 {
		t.Fatalf("got %d, %q", code, stderr)
	}

	written, err := os.ReadFile(output) //nolint:gosec // The test's own file
	if err != nil {
		t.Fatal(err)
	}

	for _, args := range [][]string{{"-o", "-"}, {"--output", "-", "--ci=false", "--force=false"}} {
		code, stdout, stderr := command(t, inCI, append(args, "a.json", "--cwd", dir)...)
		if code != 0 || stdout != string(written) || stderr != "" {
			t.Errorf("%v: got %d, %q, %q", args, code, stdout, stderr)
		}
	}

	if entries, err := os.ReadDir(dir); err != nil || len(entries) != 1 {
		t.Errorf("got %v, %v", entries, err)
	}
}

// The options about the output file are errors without one, rather than ignored.
func TestPrintOutputOptions(t *testing.T) {
	t.Parallel()

	for flag, args := range map[string][]string{
		"--write": {"--write"}, "--check": {"--ci"}, "--dry-run": {"--dry-run"}, "--force": {"--force"}, "--manifest": {"--manifest", "m.json"},
		"--signed": {"--signed"},
	} {
		code, stdout, stderr := command(t, noEnv, append(args, "a.json", "-o", "-")...)
		if code != 1 || stdout != "" || stderr != flag+" is about the output file, which --output - doesn't write\n" {
			t.Errorf("%s: got %d, %q, %q", flag, code, stdout, stderr)
		}
	}
}

// brokenWriter fails to write, as to a full disk.
type brokenWriter struct{}

func (brokenWriter) Write([]byte) (int, error) {
	return 0, os.ErrClosed
}

func TestPrintFailure(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()

	code, stdout, message := command(t, noEnv, "none.json", "--cwd", dir, "-o", "-")
	if code != 1 || stdout != "" || !strings.Contains(message, "none.json") {
		t.Errorf("got %d, %q, %q", code, stdout, message)
	}

	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	var stderr bytes.Buffer

	code = run(t.Context(), []string{"a.json", "--cwd", dir, "-o", "-"}, brokenWriter{}, &stderr, noEnv)
	if code != 1 || !strings.Contains(stderr.String(), os.ErrClosed.Error()) {
		t.Errorf("got %d, %q", code, stderr.String())
	}
}

func TestForce(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.json", `{"type": "string"}`)
	writeSchema(t, dir, "a.go", "package hand\n")

	code, stdout, stderr := command(t, noEnv, "a.json", "--cwd", dir, "--write")
	if code != 1 || stdout != "" || !strings.Contains(stderr, "Pass --force") ||
		!strings.Contains(stderr, filepath.Join(dir, "a.go")) {
		t.Errorf("got %d, %q, %q", code, stdout, stderr)
	}

	if code, _, stderr := command(t, noEnv, "a.json", "--cwd", dir, "--write", "--force"); code != 0 {
		t.Errorf("got %d, %q", code, stderr)
	}
}

// `go generate` says which package its line is in.
func TestGoGeneratePackage(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	generating := func(name string) string {
		if name == "GOPACKAGE" {
			return "api"
		}

		return ""
	}

	for _, item := range []struct {
		getenv   func(string) string
		expected string
		args     []string
	}{
		{noEnv, "package schema\n", nil},
		{generating, "package api\n", nil},
		{generating, "package other\n", []string{"--package", "other"}},
	} {
		code, _, stderr := command(t, item.getenv, append([]string{"a.json", "--cwd", dir, "--write"}, item.args...)...)
		if code != 0 {
			t.Fatalf("got %d, %q", code, stderr)
		}

		source, err := os.ReadFile(filepath.Join(dir, "a.go")) //nolint:gosec // The test's own file
		if err != nil || !bytes.Contains(source, []byte(item.expected)) {
			t.Errorf("expected %q: got %s, %v", item.expected, source, err)
		}
	}
}

// inCI is an environment that says it is CI.
func inCI(name string) string {
	return map[string]string{"CI": "true"}[name]
}

// Only --write, or a check turned off, writes, in CI and outside of it.
func TestWrite(t *testing.T) {
	t.Parallel()

	for _, flag := range []string{"--write", "--write=true", "--check=false", "--ci=false"} {
		for where, getenv := range map[string]func(string) string{"in CI": inCI, "outside of CI": noEnv} {
			dir := t.TempDir()
			output := filepath.Join(dir, "a.go")
			writeSchema(t, dir, "a.json", `{"type": "string"}`)

			code, stdout, stderr := command(t, getenv, flag, "a.json", "--cwd", dir)
			if code != 0 || stdout != output+"\n" || stderr != "" {
				t.Errorf("%s %s: got %d, %q, %q", flag, where, code, stdout, stderr)
			}

			if _, err := os.Stat(output); err != nil {
				t.Errorf("%s %s: %v", flag, where, err)
			}
		}
	}
}

// Anything else fails for an outdated output, ending with how to write it, in CI and outside of it.
func TestCheck(t *testing.T) {
	t.Parallel()

	for _, args := range [][]string{nil, {"--check"}, {"--ci"}, {"--write=false"}, {"--dry-run", "--check"}} {
		for where, getenv := range map[string]func(string) string{"in CI": inCI, "outside of CI": noEnv} {
			dir := t.TempDir()
			output := filepath.Join(dir, "a.go")
			writeSchema(t, dir, "a.json", `{"type": "string"}`)

			code, stdout, stderr := command(t, getenv, append(args, "a.json", "--cwd", dir)...)
			if code != 1 || stdout != "" || stderr != "File "+output+" not up to date. Reason: file-not-exist\n"+
				"To update it, run the same command with --write\n" {
				t.Errorf("%v %s: got %d, %q, %q", args, where, code, stdout, stderr)
			}

			if _, err := os.Stat(output); !os.IsNotExist(err) {
				t.Errorf("%v %s wrote the output: %v", args, where, err)
			}
		}
	}
}

// An output that is up to date passes, and prints nothing.
func TestUpToDate(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	for index, flag := range []string{"--write", "--write", "--check", "--dry-run"} {
		code, stdout, stderr := command(t, noEnv, "a.json", "--cwd", dir, flag)
		if code != 0 || (stdout == "") != (index > 0) || stderr != "" {
			t.Errorf("%s: got %d, %q, %q", flag, code, stdout, stderr)
		}
	}
}

// A dry run prints what would be written, and neither writes nor fails, in CI too.
func TestDryRun(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	output := filepath.Join(dir, "a.go")
	writeSchema(t, dir, "a.json", `{"type": "string"}`)

	for _, args := range [][]string{{"--dry-run"}, {"--dry-run", "--write"}} {
		for _, getenv := range []func(string) string{inCI, noEnv} {
			code, stdout, stderr := command(t, getenv, append(args, "a.json", "--cwd", dir)...)
			if code != 0 || stdout != output+"\n" || stderr != "" {
				t.Errorf("%v: got %d, %q, %q", args, code, stdout, stderr)
			}

			if _, err := os.Stat(output); !os.IsNotExist(err) {
				t.Errorf("%v wrote the output: %v", args, err)
			}
		}
	}
}

func TestOptions(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "a.yaml", "type: object\nproperties: {a: {type: string, nullable: true}}\nx-other: 1\n")

	code, _, stderr := command(t, noEnv, "--cwd", dir, "a.yaml", "--name", "Root", "--no-strict", "--open-api-30",
		"--no-fetch", "--dry-run", "--manifest", "manifest.json", "--force")
	if code != 0 || stderr != "" {
		t.Errorf("got %d, %q", code, stderr)
	}

	if _, err := os.Stat(filepath.Join(dir, "a.go")); !os.IsNotExist(err) {
		t.Errorf("dry run wrote the output: %v", err)
	}

	code, _, stderr = command(t, noEnv, "--cwd", dir, "a.yaml", "--fetch-host", "example.com", "--fetch-host",
		"*.example.org")
	if code != 1 || !strings.Contains(stderr, "nullable") {
		t.Errorf("got %d, %q", code, stderr)
	}
}

// --parameter-defaults changes the output, so an output written without it is not up to date with it.
func TestParameterDefaults(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeSchema(t, dir, "api.json", `{"openapi": "3.1.0", "info": {"title": "API", "version": "1"}, "paths": {"/a": {
		"get": {"parameters": [{"name": "n", "in": "query", "schema": {"type": "integer", "default": 1}}]}
	}}}`)

	if code, _, stderr := command(t, noEnv, "--cwd", dir, "api.json", "--manifest", "manifest.json", "--write"); code != 0 {
		t.Fatalf("got %d, %q", code, stderr)
	}

	code, _, stderr := command(t, noEnv, "--cwd", dir, "api.json", "--manifest", "manifest.json", "--parameter-defaults",
		"--ci")
	if code != 1 || !strings.Contains(stderr, "not up to date") {
		t.Errorf("got %d, %q", code, stderr)
	}
}

func TestUsageErrors(t *testing.T) {
	t.Parallel()

	for _, args := range [][]string{
		{},
		{"a.json", "b.json"},
		{"--unknown", "a.json"},
		{"a.json", "--no-fetch", "--fetch-host", "example.com"},
		{"a.json", "--write", "--check"},
		{"a.json", "--write", "--ci"},
		{"a.json", "--write", "--ci=false"},
		{"a.json", "--write="},
	} {
		if code, stdout, stderr := command(t, noEnv, args...); code != 1 || stdout != "" || stderr == "" {
			t.Errorf("%v: got %d, %q, %q", args, code, stdout, stderr)
		}
	}
}

func TestHelpAndVersion(t *testing.T) {
	t.Parallel()

	if code, stdout, stderr := command(t, noEnv, "--help"); code != 0 || !strings.Contains(stdout, "Usage: genever") || stderr != "" ||
		!strings.Contains(stdout, "-fetch-host") {
		t.Errorf("got %d, %q, %q", code, stdout, stderr)
	}

	if code, stdout, _ := command(t, noEnv, "--version"); code != 0 || stdout != "genever-go "+genever.Version()+"\n" {
		t.Errorf("got %d, %q", code, stdout)
	}
}

// main runs with the process's arguments, and exits with the code.
//
//nolint:paralleltest // It changes the process's arguments
func TestMainExits(t *testing.T) {
	original, originalExit := os.Args, exit

	t.Cleanup(func() { os.Args, exit = original, originalExit })

	code := -1
	exit = func(c int) { code = c }
	os.Args = []string{"genever", "--version"}

	main()

	if code != 0 {
		t.Errorf("got %d", code)
	}
}
