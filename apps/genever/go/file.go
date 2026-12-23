package genever

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/golang"
	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	populatefiles "github.com/JacobLey/leyman/apps/populate-files/go"
	generatedsignature "github.com/JacobLey/leyman/tools/generated-signature/go"
)

//go:embed VERSION
var versionFile string

// Version is genever's, recorded in manifests so a new version regenerates its files.
func Version() string {
	return strings.TrimSpace(versionFile)
}

// FileOptions of GenerateFile.
type FileOptions struct {
	Options

	// Client fetches URLs, or nil for http.DefaultClient's defaults. Its CheckRedirect is never called: GenerateFile
	// follows redirects itself, only to allowed hosts, through a copy of the client. Each URL has 30 seconds to load, its
	// redirects and body included, or it fails with ErrLoad.
	Client *http.Client
	// Cwd is the directory that the input, Output and Manifest are relative to, or the working directory when empty.
	Cwd string
	// Output is the Go file to write. Defaults to the input path, without a .json, .yaml or .yml extension, with .go.
	Output string
	// Manifest records the output, and hashes of its inputs, in this manifest (as populate-files writes it). A call without
	// Write then finds an output still matching it up to date without reading URLs.
	Manifest string
	// FetchHosts are the only hosts URLs may be loaded from, e.g. example.com, localhost:8080, or *.example.com for its
	// subdomains. Without any, every host is.
	FetchHosts []string
	// NoFetch loads only files, never URLs, whatever FetchHosts.
	NoFetch bool
	// Write writes the output. Without it, GenerateFile writes nothing, and fails with a populatefiles.CheckError when the
	// output is out of date, unless DryRun.
	Write bool
	// DryRun reports whether the output would be written, without writing it or failing, even with Write.
	DryRun bool
	// Signed signs the output, and refuses to overwrite it if it was edited or isn't signed.
	Signed bool
	// Force overwrites the output even if genever didn't write it or, with Signed or Manifest, if it was edited.
	Force bool
}

// checks is whether an outdated output fails, rather than being written or reported.
func (options FileOptions) checks() bool {
	return !options.Write && !options.DryRun
}

// A FileResult is the output of GenerateFile, and whether it was (or would be) written.
type FileResult struct {
	// Output is its absolute path.
	Output string
	// Updated is whether it was (or, with DryRun, would be) written. Without either, an outdated output fails instead.
	Updated bool
}

// fileScheme is the scheme of the URI of a file.
const fileScheme = "file"

// schemaExtension is the extension of a schema file, which the output's replaces.
var schemaExtension = regexp.MustCompile(`(?i)\.(?:json|ya?ml)$`)

// identity is what generated a file, recorded in its manifest entry. The entry also has the input's key as `input`, as the
// files it was generated from don't say which of them that is.
type identity struct {
	generator string
	options   string
}

// generatorIdentity is genever's version, and a hash of the options that change the output, with defaults resolved.
func generatorIdentity(options FileOptions) identity {
	resolved := struct {
		Name              string `json:"name"`
		Package           string `json:"package"`
		OpenAPI30         bool   `json:"openApi30"`
		ParameterDefaults bool   `json:"parameterDefaults"`
		Signed            bool   `json:"signed"`
		Strict            bool   `json:"strict"`
	}{
		Name:              options.Name,
		Package:           options.Package,
		OpenAPI30:         options.OpenAPI30,
		ParameterDefaults: options.ParameterDefaults,
		Signed:            options.Signed,
		Strict:            !options.NoStrict,
	}

	if resolved.Name == "" {
		resolved.Name = "Schema"
	}

	if resolved.Package == "" {
		resolved.Package = "schema"
	}

	encoded, _ := json.Marshal(resolved) //nolint:errchkjson // Only strings and booleans

	return identity{generator: "genever-go@" + Version(), options: generatedsignature.ContentHash(encoded)}
}

// fileURI is the URI of a file, by its absolute path.
func fileURI(path string) string {
	return (&url.URL{Scheme: fileScheme, Path: filepath.ToSlash(path)}).String() //nolint:exhaustruct_v5 // A file URL
}

// inputKey is how an input is recorded: a file relative to the manifest (starting with "."), or else its URI.
func inputKey(manifestDir, uri string) string {
	parsed, err := url.Parse(uri)
	if err == nil && parsed.Scheme == fileScheme {
		// Only fails for a path on another Windows volume, kept as its URI
		if relative, err := filepath.Rel(manifestDir, filepath.FromSlash(parsed.Path)); err == nil {
			relative = filepath.ToSlash(relative)
			if !strings.HasPrefix(relative, "../") {
				relative = "./" + relative
			}

			return relative
		}
	}

	return uri
}

// isUpToDate reports whether the output still matches its manifest entry: by the same generator and options, unedited,
// and from the same input and files with the same content. URLs aren't read again.
func isUpToDate(manifestPath, output, inputURI string, generator identity) bool {
	manifestText, manifestErr := os.ReadFile(manifestPath) //nolint:gosec // The manifest asked for
	outputText, outputErr := os.ReadFile(output)           //nolint:gosec // The output asked for

	if manifestErr != nil || outputErr != nil {
		return false
	}

	manifest, err := generatedsignature.ParseManifest(manifestText)
	if err != nil {
		return false
	}

	dir := filepath.Dir(manifestPath)

	// Keyed as populate-files writes it
	relative, _ := filepath.Rel(dir, output)

	entry, listed := manifest.Files[filepath.ToSlash(relative)]
	if !listed || entry.Inputs["generator"] != generator.generator || entry.Inputs["options"] != generator.options ||
		entry.Inputs["input"] != inputKey(dir, inputURI) ||
		generatedsignature.VerifyManifestEntry(outputText, entry).Status != generatedsignature.StatusValid {
		return false
	}

	return inputsUnchanged(dir, entry.Inputs)
}

// inputsUnchanged reports whether each file of an entry's inputs (keys starting with ".") still has its hash.
func inputsUnchanged(dir string, inputs map[string]string) bool {
	for key, hash := range inputs {
		if !strings.HasPrefix(key, ".") {
			continue
		}

		current, err := os.ReadFile(filepath.Join(dir, filepath.FromSlash(key))) //nolint:gosec // An input it lists
		if err != nil || generatedsignature.ContentHash(current) != hash {
			return false
		}
	}

	return true
}

// resolve is a path relative to a directory, unless it is absolute.
func resolve(dir, path string) string {
	if filepath.IsAbs(path) {
		return filepath.Clean(path)
	}

	return filepath.Join(dir, path)
}

// parseInput reads a schema file's text, as YAML when its extension is .yaml or .yml.
func parseInput(path string, text []byte) (any, error) {
	if !strings.HasSuffix(strings.ToLower(path), ".yaml") && !strings.HasSuffix(strings.ToLower(path), ".yml") {
		return jsonv.Parse(text) //nolint:wrapcheck // ErrSyntax, already saying what is wrong
	}

	return convert.ParseYAML(text) //nolint:wrapcheck // ErrYAML, already saying what is wrong
}

// filePaths are the absolute paths of GenerateFile.
type filePaths struct {
	cwd    string
	input  string
	output string
	// manifest is empty without one.
	manifest string
}

// resolveFilePaths resolves the paths of GenerateFile against its Cwd, with the output's default.
func resolveFilePaths(input string, options FileOptions) (filePaths, error) {
	cwd, err := filepath.Abs(options.Cwd)
	if err != nil {
		return filePaths{}, fmt.Errorf("resolving cwd: %w", err)
	}

	paths := filePaths{cwd: cwd, input: resolve(cwd, input), output: options.Output, manifest: ""}
	if paths.output == "" {
		paths.output = schemaExtension.ReplaceAllString(paths.input, "") + ".go"
	}

	paths.output = resolve(cwd, paths.output)

	if options.Manifest != "" {
		paths.manifest = resolve(cwd, options.Manifest)
	}

	return paths, nil
}

// GenerateFile generates Go types from a JSON Schema file, or OpenAPI document, and fails unless the output holds them,
// or with Write writes them, as populate-files checks and writes a file. The files and URLs the schema refers to are
// loaded, as JSON, or as YAML for a .yaml or .yml path (or a URL served as YAML).
//
// An output with content genever didn't write fails with a populatefiles.OwnershipError, unless Force, and one that is
// the input, or a file it refers to, always fails with ErrOutput.
//
// Options.BaseURI is the input file's URL.
func GenerateFile(ctx context.Context, input string, options FileOptions) (FileResult, error) {
	paths, err := resolveFilePaths(input, options)
	if err != nil {
		return FileResult{}, err
	}

	cwd, inputPath, output, manifestPath := paths.cwd, paths.input, paths.output, paths.manifest

	generator := generatorIdentity(options)
	if manifestPath != "" && options.checks() && isUpToDate(manifestPath, output, fileURI(inputPath), generator) {
		return FileResult{Output: output, Updated: false}, nil
	}

	source, sources, err := generateFromFile(ctx, inputPath, options)
	if err != nil {
		return FileResult{}, err
	}

	if err := checkOutput(output, sources, options); err != nil {
		return FileResult{}, err
	}

	var inputs map[string]string
	if manifestPath != "" {
		inputs = manifestInputs(filepath.Dir(manifestPath), fileURI(inputPath), generator, sources)
	}

	result, err := populatefiles.PopulateFile(
		populatefiles.File{ManifestInputs: inputs, Path: output, Content: source.Text, Signed: options.Signed},
		populatefiles.Options{
			Cwd:                 cwd,
			TargetDir:           "",
			Manifest:            manifestPath,
			Write:               options.Write,
			DryRun:              options.DryRun,
			Force:               options.Force,
			Clean:               false,
			UnsafeCleanUnlisted: false,
		},
	)
	if err != nil {
		return FileResult{}, err //nolint:wrapcheck // populate-files' errors, which callers match
	}

	return FileResult{Output: output, Updated: result.Updated}, nil
}

// GenerateFileSource generates the source GenerateFile would write, without writing it or reading an existing output. The
// options about the output file aren't used: Output, Manifest, Write, DryRun, Signed and Force.
func GenerateFileSource(ctx context.Context, input string, options FileOptions) (Source, error) {
	paths, err := resolveFilePaths(input, options)
	if err != nil {
		return Source{Text: nil, Names: nil}, err
	}

	source, _, err := generateFromFile(ctx, paths.input, options)

	return source, err
}

// manifestInputs are what a manifest entry records of what generated the output, and each file and URL read.
func manifestInputs(
	manifestDir, inputURI string, generator identity, sources map[string][]byte,
) map[string]string {
	inputs := map[string]string{
		"generator": generator.generator, "input": inputKey(manifestDir, inputURI), "options": generator.options,
	}
	for uri, text := range sources {
		inputs[inputKey(manifestDir, uri)] = generatedsignature.ContentHash(text)
	}

	return inputs
}

// checkOutput fails if writing the output would lose a schema that was read, or content genever didn't write.
func checkOutput(output string, sources map[string][]byte, options FileOptions) error {
	if isSource(output, sources) {
		return fmt.Errorf("%w: %s", ErrOutput, output)
	}

	// With a signature or a manifest, populate-files decides, by the output's hash. A check never writes
	if options.Manifest != "" || options.checks() || options.Signed || options.Force {
		return nil
	}

	return checkGenerated(output)
}

// checkGenerated fails unless a file is genever's to overwrite: one with genever's header, or with nothing to lose.
func checkGenerated(path string) error {
	existing, err := os.ReadFile(path) //nolint:gosec // The output asked for
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}

	if err != nil {
		return fmt.Errorf("reading %s: %w", path, err)
	}

	if len(bytes.TrimSpace(existing)) == 0 {
		return nil
	}

	// Under a signature's line, in a file that was signed
	for line := range bytes.Lines(existing) {
		if string(bytes.TrimRight(line, "\r\n")) == golang.Header {
			return nil
		}
	}

	return &populatefiles.OwnershipError{Err: nil, Path: path, Reason: populatefiles.OwnershipNotOwned, Detail: ""}
}

// isSource reports whether a path is of one of the files read, by URI.
func isSource(path string, sources map[string][]byte) bool {
	info, err := os.Stat(path)
	if err != nil {
		return false
	}

	for uri := range sources {
		// Each was read, so is a valid URI
		parsed, _ := url.Parse(uri)
		if parsed.Scheme != fileScheme {
			continue
		}

		if source, err := os.Stat(filepath.FromSlash(parsed.Path)); err == nil && os.SameFile(info, source) {
			return true
		}
	}

	return false
}

// generateFromFile reads, loads and generates a schema file, and returns the source with the text of each file and URL
// read, by URI.
func generateFromFile(
	ctx context.Context, inputPath string, options FileOptions,
) (Source, map[string][]byte, error) {
	none := Source{Text: nil, Names: nil}

	text, err := os.ReadFile(inputPath) //nolint:gosec // The input asked for
	if err != nil {
		return none, nil, fmt.Errorf("reading %s: %w", inputPath, err)
	}

	baseURI := fileURI(inputPath)
	sources := map[string][]byte{baseURI: text}

	root, err := parseInput(inputPath, text)
	if err != nil {
		return none, nil, err
	}

	var hosts []string
	if !options.NoFetch {
		hosts = options.FetchHosts
	}

	bundle, err := convert.Load(ctx, root, convert.LoadOptions{
		OnRead:       func(uri string, read []byte) { sources[uri] = read },
		Client:       options.Client,
		BaseURI:      baseURI,
		FetchHosts:   hosts,
		Fetch:        !options.NoFetch,
		FetchTimeout: convert.FetchTimeout,
	})
	if err != nil {
		return none, nil, err //nolint:wrapcheck // An Error, whose kind and pointer callers read
	}

	generateOptions := options.Options
	generateOptions.BaseURI = baseURI

	output, err := generate(bundle, generateOptions)
	if err != nil {
		return none, nil, err
	}

	return newSource(output), sources, nil
}
