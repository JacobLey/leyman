// Command genever writes Go types for a JSON Schema file, or the schemas of an OpenAPI document.
//
// Usage:
//
//	genever [flags] <input>
//
// Its flags are the TypeScript genever CLI's, with --package for the Go package, and without the options that only
// shape TypeScript types. Run it with --help for the list.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"

	genever "github.com/JacobLey/leyman/apps/genever/go"
	populatefiles "github.com/JacobLey/leyman/apps/populate-files/go"
)

// exit ends the process, swapped by tests.
//
//nolint:gochecknoglobals // Swapped only by tests
var exit = os.Exit

func main() {
	exit(run(context.Background(), os.Args[1:], os.Stdout, os.Stderr, os.Getenv))
}

// ciVariables are the generic environment variables that the ci-info package (which the TypeScript CLI uses) reads as
// running in CI.
//
//nolint:gochecknoglobals // Never changed
var ciVariables = []string{
	"BUILD_ID", "BUILD_NUMBER", "CI", "CI_APP_ID", "CI_BUILD_ID", "CI_BUILD_NUMBER", "CI_NAME",
	"CONTINUOUS_INTEGRATION", "RUN_ID",
}

// isCI reports whether the environment is CI, unless CI is "false".
func isCI(getenv func(string) string) bool {
	if getenv("CI") == "false" {
		return false
	}

	for _, name := range ciVariables {
		if getenv(name) != "" {
			return true
		}
	}

	return false
}

// defaultPackage is the package of the file whose go:generate line runs the command, as `go generate` sets it
// (https://pkg.go.dev/cmd/go#hdr-Generate_Go_files_by_processing_source), or else schema.
func defaultPackage(getenv func(string) string) string {
	if name := getenv("GOPACKAGE"); name != "" {
		return name
	}

	return "schema"
}

// flags are the parsed command line.
type flags struct {
	options     genever.FileOptions
	positionals []string
	version     bool
	// ci is whether --ci was given, rather than a default of the environment.
	ci bool
}

// printed is the --output that prints the types rather than writing a file.
const printed = "-"

// outputFlag is a given flag about the output file, or empty without one.
func (parsed flags) outputFlag() string {
	switch options := parsed.options; {
	case parsed.ci && options.Check:
		return "--ci"
	case options.DryRun:
		return "--dry-run"
	case options.Force:
		return "--force"
	case options.Manifest != "":
		return "--manifest"
	case options.Signed:
		return "--signed"
	default:
		return ""
	}
}

// newFlagSet defines the flags, filling in parsed.
func newFlagSet(parsed *flags, stderr io.Writer, getenv func(string) string) *flag.FlagSet {
	set := flag.NewFlagSet("genever", flag.ContinueOnError)
	set.SetOutput(stderr)
	// Written by run, to stdout when asked for
	set.Usage = func() {}

	options := &parsed.options

	for _, name := range []string{"o", "output"} {
		set.StringVar(&options.Output, name, "",
			"Path of the Go file to write, or - to print it. Defaults to the input path, with a .go extension")
	}

	set.StringVar(&options.Name, "name", "Schema", "Name of the root schema type. Not used for an OpenAPI document")
	set.StringVar(&options.Package, "package", defaultPackage(getenv), "Package of the Go file. Defaults to that of the "+
		"file with the go:generate line, or else to schema")
	set.BoolVar(&options.NoStrict, "no-strict", false, "Accept likely mistakes in the schema, such as unknown keywords")
	set.BoolVar(&options.OpenAPI30, "open-api-30", false, "Read the schema as an OpenAPI 3.0 schema, which allows "+
		"nullable and example. An OpenAPI document's own version is used instead")
	set.BoolVar(&options.ParameterDefaults, "parameter-defaults", false, "With an OpenAPI document, also write each "+
		"operation's Request type: what a handler gets once a validator fills in parameters' defaults")
	set.BoolVar(&options.NoFetch, "no-fetch", false, "Load only files the schema references, not URLs")
	set.Func("fetch-host", "Load only URLs of this host, e.g. example.com, localhost:8080, or *.example.com for its "+
		"subdomains. Repeat for more hosts", func(host string) error {
		options.FetchHosts = append(options.FetchHosts, host)

		return nil
	})
	set.BoolVar(&options.Check, "ci", isCI(getenv), "Fail if the output file is not up to date. Implies --dry-run. "+
		"Defaults to whether it runs in CI")
	set.BoolVar(&options.DryRun, "dry-run", false, "Do not write the output file")
	set.BoolVar(&options.Signed, "signed", false,
		"Sign the output file, and refuse to overwrite it if it was edited or is not signed")
	set.BoolVar(&options.Force, "force", false, "Overwrite the output file even if genever didn't write it or, "+
		"with --signed or --manifest, if it was edited")
	set.StringVar(&options.Manifest, "manifest", "", "Record the output, and hashes of its inputs, in this manifest. "+
		"With --ci, an output still matching it is up to date without fetching URLs")
	set.StringVar(&options.Cwd, "cwd", ".", "Directory the paths are relative to")
	set.BoolVar(&parsed.version, "version", false, "Print the version")

	return set
}

// printUsage writes how to use the command.
func printUsage(output io.Writer, getenv func(string) string) {
	_, _ = fmt.Fprintln(output, "Usage: genever [flags] <input>\n\n"+
		"Write Go types for a JSON Schema file, or the schemas of an OpenAPI document. A .yaml or .yml file is read "+
		"as YAML.\n\nFlags:")

	newFlagSet(new(flags), output, getenv).PrintDefaults()
}

// parse reads the command line, with flags before or after the input.
func parse(args []string, stderr io.Writer, getenv func(string) string) (flags, error) {
	var parsed flags

	set := newFlagSet(&parsed, stderr, getenv)

	for {
		if err := set.Parse(args); err != nil {
			return parsed, err //nolint:wrapcheck // The flag package's error, which it already printed
		}

		if set.NArg() == 0 {
			set.Visit(func(given *flag.Flag) { parsed.ci = parsed.ci || given.Name == "ci" })

			return parsed, nil
		}

		parsed.positionals = append(parsed.positionals, set.Arg(0))
		args = set.Args()[1:]
	}
}

// usageProblem is what is wrong with flags or inputs that parsed, or empty if nothing is.
func usageProblem(parsed flags) string {
	switch {
	case len(parsed.positionals) != 1:
		return fmt.Sprintf("Expected one input, got %d: %s", len(parsed.positionals), strings.Join(parsed.positionals, " "))
	case parsed.options.NoFetch && parsed.options.FetchHosts != nil:
		return "--fetch-host loads URLs, which --no-fetch disables"
	case parsed.options.Output == printed && parsed.outputFlag() != "":
		return parsed.outputFlag() + " is about the output file, which --output - doesn't write"
	default:
		return ""
	}
}

// run runs the command, and returns its exit code: 0, or 1 on any error.
func run(ctx context.Context, args []string, stdout, stderr io.Writer, getenv func(string) string) int {
	parsed, err := parse(args, stderr, getenv)

	switch {
	case errors.Is(err, flag.ErrHelp):
		printUsage(stdout, getenv)

		return 0
	case err != nil:
		printUsage(stderr, getenv)

		return 1
	case parsed.version:
		_, _ = fmt.Fprintln(stdout, "genever-go", genever.Version())

		return 0
	}

	if problem := usageProblem(parsed); problem != "" {
		_, _ = fmt.Fprintln(stderr, problem)

		return 1
	}

	if err := generate(ctx, parsed, stdout); err != nil {
		if errors.Is(err, populatefiles.ErrOwnership) {
			_, _ = fmt.Fprintln(stderr, "The output file may hold edits, so it was not overwritten. Pass --force to "+
				"overwrite it, or --output to write another")
		}

		_, _ = fmt.Fprintln(stderr, err)

		return 1
	}

	return 0
}

// generate writes the output and prints its path if it changed, or, with --output -, prints its source.
func generate(ctx context.Context, parsed flags, stdout io.Writer) error {
	input := parsed.positionals[0]

	if parsed.options.Output == printed {
		source, err := genever.GenerateFileSource(ctx, input, parsed.options)
		if err != nil {
			return err //nolint:wrapcheck // genever's errors say what is wrong
		}

		_, err = stdout.Write(source.Text)

		return err //nolint:wrapcheck // Says what is wrong
	}

	result, err := genever.GenerateFile(ctx, input, parsed.options)
	if err != nil {
		return err //nolint:wrapcheck // genever's errors say what is wrong
	}

	if result.Updated {
		_, _ = fmt.Fprintln(stdout, result.Output)
	}

	return nil
}
