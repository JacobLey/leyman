package convert

import (
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/JacobLey/leyman/apps/genever/go/internal/gerr"
	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
)

// LoadOptions are what Load reads, and how.
type LoadOptions struct {
	// OnRead is called with the text of each file or URL read, by the URI it was referenced by, e.g. to record hashes of
	// the inputs. It may be nil.
	OnRead func(uri string, text []byte)
	// Client fetches URLs, or nil for http.DefaultClient's defaults. Load fetches through a copy whose CheckRedirect
	// stops at each redirect, as it follows redirects itself, only to allowed hosts.
	Client *http.Client
	// BaseURI is the URI the input was read from, which relative references resolve against.
	BaseURI string
	// FetchHosts are the hosts URLs may be loaded from, as allowHosts reads them. Without any, Fetch decides.
	FetchHosts []string
	// Fetch loads URLs from any host. Otherwise only files are loaded.
	Fetch bool
	// FetchTimeout is how long each URL has to load, its redirects and body included. Zero is FetchTimeout.
	FetchTimeout time.Duration
}

// FetchTimeout is how long each URL has to load by default, its redirects and body included, before it fails to load.
// The default client has no timeout of its own, so a server that never answers would hold `genever --ci` forever.
const FetchTimeout = 30 * time.Second

// maxRedirects is as many redirects as a browser's fetch follows.
const maxRedirects = 20

// yamlPath is the path of a YAML file, rather than JSON.
var yamlPath = regexp.MustCompile(`(?i)\.ya?ml$`)

// unloadable is why a resource can't be loaded.
type unloadable struct {
	// cause is the underlying error, e.g. the file system's or the parser's, if there was one.
	cause  error
	reason string
}

// A loadFailure is a resource that failed to load, and the `$ref` that needed it.
type loadFailure struct {
	unloadable

	uri            string
	pointer        string
	referencedFrom string
	// isRefused is whether it fails even if another loaded schema declares its URI.
	isRefused bool
}

// A pendingReference is a `$ref` to load, in the file or URL at referencedFrom.
type pendingReference struct {
	documentReference

	referencedFrom string
	// kind is what it refers to: a schema, or an OpenAPI object (in a reference object).
	kind objectKind
}

// A loader loads every file and URL an input references.
type loader struct {
	ctx       context.Context //nolint:containedctx // Only lives for one call of Load
	options   LoadOptions
	isAllowed hostFilter
	client    *http.Client
	// known are the URIs of the schemas and OpenAPI files found so far, which need no loading, each with the URI of the
	// file it is in: the input's, or the one a loaded file was read from, after redirects.
	known map[string]string
	// attempted are the URIs loaded, or that failed to.
	attempted map[string]bool
	// resources are the loaded schemas, to embed.
	resources []embedded
	failures  []loadFailure
	// files are the OpenAPI documents loaded, by the URI they were referenced by.
	files map[string]*loadingFile
	// pending are the references still to load, as a stack: the last is next. Each file's are pushed in reverse, so
	// references load in the order they appear, each followed by what it refers to.
	pending []pendingReference
	// inputDialect is the input's dialect, which a file of OpenAPI objects it references has.
	inputDialect   Dialect
	isInputDraft04 bool
}

// An embedded is a schema to embed in the input.
type embedded struct {
	schema *jsonv.Object
	// isAlias is a schema that only gives another URI to a loaded resource (`{ $id, $ref }`), which references see
	// through, rather than a type of its own.
	isAlias bool
}

// A loadingFile is an OpenAPI document being loaded.
type loadingFile struct {
	OpenAPIFile

	// walked are the objects whose schemas have been found, by kind and JSON Pointer.
	walked map[walkedObject]bool
}

// A walkedObject is an object of an OpenAPI file whose schemas have been found.
type walkedObject struct {
	pointer string
	kind    objectKind
}

// A Bundle is an input, and every file and URL it references.
type Bundle struct {
	// Input is the input, with every schema it references embedded.
	Input jsonv.Value
	// Files are the OpenAPI documents the input references, by URI, for Options.Files.
	Files map[string]OpenAPIFile
	// Aliases are the JSON Pointers of the aliases embedded in the input, for Options.Aliases: schemas that only give
	// another URI to a loaded resource (`{ $id, $ref }`), e.g. the URL a file was loaded from when its own `$id` is
	// another. A schema the input itself wrote with only `$id` and `$ref` is not one of them.
	Aliases map[string]bool
}

// Load loads every file and URL an input references, and everything they reference in turn. The input is a schema, or
// an OpenAPI document, whose schemas' references are loaded.
//
// Loaded schemas are embedded in the input's `$defs` (or an OpenAPI document's `components.schemas`) with an absolute
// `$id`, named after their `title`, or else their file name. References are left as they are, and resolve to the
// embedded schemas by URI, as in the bundling process of JSON Schema 2020-12. The input is returned as it is if it
// references nothing to load.
//
// Another OpenAPI document isn't a schema, so isn't embedded: it's returned beside the input, with the schemas of it
// that are used, which are its components' and those referenced in it.
//
// A file or URL that can't be loaded fails with ErrLoad, unless another loaded schema declares its URI with `$id`. So
// does a URL's schema that refers to a file, or identifies as one, whatever other schemas declare. A loaded schema that
// isn't valid fails as the input would, with a pointer into that schema. An allowed host that is not a host fails with
// ErrHost.
func Load(ctx context.Context, input jsonv.Value, options LoadOptions) (Bundle, error) {
	none := Bundle{Input: nil, Files: nil, Aliases: nil}

	isAllowed, err := fetchFilter(options.Fetch, options.FetchHosts)
	if err != nil {
		return none, err
	}

	inputDialect, isDocument, err := DocumentDialect(input)
	if err != nil {
		return none, err
	}

	client := noRedirects(options.Client)

	schema, isSchema := input.(*jsonv.Object)
	isInputDraft04 := false

	if isSchema && !isDocument {
		isInputDraft04, _ = declaresDraft04(schema)
	}

	load := &loader{
		ctx: ctx, options: options, isAllowed: isAllowed, client: client,
		known: map[string]string{}, attempted: map[string]bool{}, inputDialect: inputDialect,
		isInputDraft04: isInputDraft04,
		// Found as references are loaded
		resources: nil, failures: nil, files: map[string]*loadingFile{}, pending: nil,
	}

	index, references, err := indexInput(input, isDocument, options.BaseURI)
	if err != nil {
		return none, err
	}

	load.queue(index, references, options.BaseURI, options.BaseURI, nil)

	if err := load.run(); err != nil { //nolint:contextcheck // The loader holds ctx, for this one call
		return none, err
	}

	files := map[string]OpenAPIFile{}
	for uri, file := range load.files {
		files[uri] = file.OpenAPIFile
	}

	if len(load.resources) == 0 {
		return Bundle{Input: input, Files: files, Aliases: map[string]bool{}}, nil
	}

	bundled, aliases := embed(schema, load.resources, isDocument)

	return Bundle{Input: bundled, Files: files, Aliases: aliases}, nil
}

// noRedirects is a shallow copy of a client (or the default client, when nil) that doesn't follow redirects, so the
// caller's client is left as it is.
func noRedirects(client *http.Client) *http.Client {
	var copied http.Client
	if client != nil {
		copied = *client
	}

	copied.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }

	return &copied
}

// indexInput indexes the schemas of an input: itself, or an OpenAPI document's, whose components must be an object to
// embed schemas in. It also returns the reference objects of a document.
func indexInput(input jsonv.Value, isDocument bool, baseURI string) (documentIndex, []objectReference, error) {
	if !isDocument {
		index, err := indexDocument(input, baseURI, false)

		return index, nil, err
	}

	if components, ok := input.(*jsonv.Object).Get("components"); ok { //nolint:forcetypeassert // A document's an object
		if _, err := readObject(components, "#/components"); err != nil {
			return documentIndex{}, nil, err
		}
	}

	parts := documentParts(input, true)
	index, err := indexSchemas(input, parts.schemas, baseURI, false)

	return index, parts.references, err
}

// queue adds the references of a file's schemas, then of its reference objects, to load. A reference object's `$ref`
// resolves against the file's URI, referencedFrom, and one that is invalid is reported where it's used. readFrom is the
// URI the file was read from, after redirects, and loadedFor the reference it was loaded for, or nil for the input.
func (l *loader) queue(
	index documentIndex, objects []objectReference, referencedFrom, readFrom string, loadedFor *pendingReference,
) {
	for _, uri := range slices.Sorted(maps.Keys(index.resources)) {
		if loadedFor != nil && isFile(uri) && !isFile(readFrom) {
			l.refuse(*loadedFor, "it identifies as "+quote(uri)+", which only a file can")
		}

		l.known[uri] = readFrom
	}

	references := make([]pendingReference, 0, len(index.references)+len(objects))
	for _, reference := range index.references {
		references = append(references,
			pendingReference{documentReference: reference, referencedFrom: referencedFrom, kind: kindSchema})
	}

	for _, object := range objects {
		ref, isString := object.ref.(string)
		if !isString {
			continue
		}

		if uri, fragment, isValid := resolveURI(ref, referencedFrom); isValid {
			references = append(references, pendingReference{
				documentReference: documentReference{uri: uri, fragment: fragment, pointer: childPointer(object.pointer, "$ref")},
				referencedFrom:    referencedFrom,
				kind:              object.kind,
			})
		}
	}

	for _, reference := range slices.Backward(references) {
		l.pending = append(l.pending, reference)
	}
}

func isFile(uri string) bool {
	return strings.HasPrefix(uri, "file:")
}

// fail records that a reference's resource can't be loaded, which only matters if no other schema declares its URI.
func (l *loader) fail(reference pendingReference, why unloadable) {
	l.failures = append(l.failures, loadFailure{
		unloadable: why, uri: reference.uri, pointer: reference.pointer, referencedFrom: reference.referencedFrom,
		isRefused: false,
	})
}

// refuse records that a reference isn't allowed, whatever other schemas declare.
func (l *loader) refuse(reference pendingReference, reason string) {
	l.fail(reference, unloadable{cause: nil, reason: reason})
	l.failures[len(l.failures)-1].isRefused = true
}

func (l *loader) run() error {
	for len(l.pending) > 0 {
		reference := l.pending[len(l.pending)-1]
		l.pending = l.pending[:len(l.pending)-1]

		if err := l.follow(reference); err != nil {
			return err
		}
	}

	// A resource may fail to load from its URI, but be declared by `$id` in another loaded schema
	for _, failure := range l.failures {
		if _, isKnown := l.known[failure.uri]; !isKnown || failure.isRefused {
			return failure.error(l.options.BaseURI)
		}
	}

	return nil
}

// follow loads what a reference refers to, unless it is loaded already.
func (l *loader) follow(reference pendingReference) error {
	if isFile(reference.uri) && !isFile(reference.referencedFrom) {
		// Whoever serves the URL would otherwise choose files of this machine to write into the types
		l.refuse(reference, "a URL can't refer to files")

		return nil
	}

	if file, ok := l.files[reference.uri]; ok {
		return l.walk(file, reference)
	}

	if _, isKnown := l.known[reference.uri]; isKnown || l.attempted[reference.uri] {
		return nil
	}

	l.attempted[reference.uri] = true

	return l.load(reference)
}

func (f loadFailure) error(baseURI string) error {
	// Other errors' pointers are into the input, so name the file only when it's another
	from := ""
	if f.referencedFrom != baseURI {
		from = ", referenced from " + quote(f.referencedFrom)
	}

	return &gerr.Error{
		Kind:           gerr.ErrLoad,
		Cause:          f.cause,
		Message:        "Could not load " + quote(f.uri) + from + ": " + f.reason,
		Pointer:        f.pointer,
		ReferencedFrom: f.referencedFrom,
	}
}

func (l *loader) load(reference pendingReference) error {
	parsed, readURI, why := l.readResource(reference.uri)
	if why != nil {
		l.fail(reference, *why)

		return nil
	}

	dialect, isDocument, err := DocumentDialect(parsed)
	if err != nil {
		l.fail(reference, unloadable{cause: err, reason: err.Error()})

		return nil //nolint:nilerr // A failure, only reported if no other schema declares the URI
	}

	if isDocument || reference.kind != kindSchema {
		return l.loadDocument(reference, parsed, dialect, isDocument)
	}

	resource, why := schemaResource(parsed, readURI, l.isInputDraft04)
	if why != nil {
		l.fail(reference, *why)

		return nil
	}

	index, err := indexDocument(resource, readURI, l.isInputDraft04)
	if err != nil {
		return err
	}

	// The `$id` of a schema may be relative to where it was loaded from
	resourceURI := index.baseURIs["#"]
	if l.loaded(reference, resourceURI, readURI) {
		return nil
	}

	resource.Set("$id", resourceURI)
	l.resources = append(l.resources, embedded{schema: resource, isAlias: false})

	if resourceURI != reference.uri {
		l.resources = append(l.resources, aliasOf(reference.uri, resourceURI))
	}

	// Referred to by its URL, even if its `$id` is another
	l.known[reference.uri] = readURI
	l.queue(index, nil, reference.uri, readURI, &reference)

	return nil
}

// loaded reports whether a schema needs no embedding: the one a reference loaded from readURI, which identifies as
// resourceURI. Either another URI that redirects to the same place loaded it already, and the reference's URI becomes
// an alias of it, or another schema identifies as resourceURI, and it fails to load.
func (l *loader) loaded(reference pendingReference, resourceURI, readURI string) bool {
	declaredIn, isKnown := l.known[resourceURI]
	if !isKnown {
		return false
	}

	if declaredIn != readURI {
		// "When multiple schemas try to identify as the same URI, validators SHOULD raise an error condition"
		// (https://json-schema.org/draft/2020-12/json-schema-core#section-9.1.2)
		l.fail(reference, unloadable{
			cause:  nil,
			reason: "it identifies as " + quote(resourceURI) + ", as a schema in " + quote(declaredIn) + " does",
		})

		return true
	}

	l.resources = append(l.resources, aliasOf(reference.uri, resourceURI))
	l.known[reference.uri] = readURI

	return true
}

// loadDocument adds a loaded OpenAPI file to the files: an OpenAPI document, with its components' schemas, or a file
// of OpenAPI objects a reference object refers to, whose schemas are in the dialect of the file that refers to it.
// Then it adds the schemas of the object the reference refers to. Its references resolve against the URI it was
// referenced by, even if redirected, so it has one URI.
func (l *loader) loadDocument(reference pendingReference, document jsonv.Value, dialect Dialect, isDocument bool) error {
	if !isDocument {
		dialect = l.inputDialect
		if from, ok := l.files[reference.referencedFrom]; ok {
			dialect = from.dialect
		}
	}

	file := &loadingFile{
		OpenAPIFile: OpenAPIFile{document: document, schemas: nil, dialect: dialect},
		walked:      map[walkedObject]bool{},
	}
	l.files[reference.uri] = file
	l.known[reference.uri] = reference.uri

	if isDocument {
		if err := l.addParts(reference, file, documentParts(document, false)); err != nil {
			return err
		}
	}

	return l.walk(file, reference)
}

// walk adds the schemas of the object a reference refers to in an OpenAPI file. A reference to nothing, or to an anchor, is
// reported where it's used, if it doesn't resolve.
func (l *loader) walk(file *loadingFile, reference pendingReference) error {
	if !isPointer(reference.fragment) {
		return nil
	}

	found, ok := followPointer(target{schema: file.document, pointer: "#"}, reference.fragment)
	walked := walkedObject{pointer: found.pointer, kind: reference.kind}

	if !ok || file.walked[walked] {
		return nil
	}

	file.walked[walked] = true

	return l.addParts(reference, file, objectParts(found, reference.kind))
}

// addParts adds schemas found in an OpenAPI file by the reference that leads to them, and queues their references, and those of the reference objects
// found. A schema inside one already found is indexed with it, under the right base URI.
func (l *loader) addParts(reference pendingReference, file *loadingFile, parts openAPIParts) error {
	added := slices.DeleteFunc(parts.schemas, func(schema target) bool {
		return slices.ContainsFunc(file.schemas, func(found target) bool {
			return schema.pointer == found.pointer || strings.HasPrefix(schema.pointer, found.pointer+"/")
		})
	})
	file.schemas = append(file.schemas, added...)

	index, err := indexSchemas(file.document, added, reference.uri, false)
	if err != nil {
		return err
	}

	l.queue(index, parts.references, reference.uri, reference.uri, &reference)

	return nil
}

// readResource reads and parses a file or URL, and returns the value, and the URI it is from after redirects.
func (l *loader) readResource(uri string) (any, string, *unloadable) {
	text, readURI, isYAML, why := l.readText(uri)
	if why != nil {
		return nil, "", why
	}

	if l.options.OnRead != nil {
		l.options.OnRead(uri, text)
	}

	if isYAML {
		parsed, err := ParseYAML(text)
		if err != nil {
			return nil, "", &unloadable{cause: err, reason: "not valid YAML: " + err.Error()}
		}

		return parsed, readURI, nil
	}

	parsed, err := jsonv.Parse(text)
	if err != nil {
		return nil, "", &unloadable{cause: err, reason: "not valid JSON"}
	}

	return parsed, readURI, nil
}

// readText reads a file or URL, and returns its text, the URI it is from after redirects, and whether it is YAML.
func (l *loader) readText(uri string) ([]byte, string, bool, *unloadable) {
	parsed, _ := url.Parse(uri)

	switch parsed.Scheme {
	case "file":
		text, err := os.ReadFile(parsed.Path)
		if err != nil {
			return nil, "", false, &unloadable{cause: err, reason: err.Error()}
		}

		return text, uri, yamlPath.MatchString(parsed.Path), nil
	case schemeHTTP, schemeHTTPS:
		if l.isAllowed == nil {
			return nil, "", false, &unloadable{cause: nil, reason: "loading URLs is disabled"}
		}

		timeout := l.options.FetchTimeout
		if timeout == 0 {
			timeout = FetchTimeout
		}

		ctx, cancel := context.WithTimeoutCause(l.ctx, timeout, errFetchTimeout)
		defer cancel()

		text, readURI, isYAML, why := l.fetch(ctx, parsed)
		if why != nil && errors.Is(context.Cause(ctx), errFetchTimeout) {
			why = &unloadable{cause: why.cause, reason: fmt.Sprintf("timed out after %d ms", timeout.Milliseconds())}
		}

		return text, readURI, isYAML, why
	default:
		return nil, "", false, &unloadable{cause: nil, reason: parsed.Scheme + ": URIs can't be loaded"}
	}
}

// errFetchTimeout is the cause of a URL's context ending when it took too long to load.
var errFetchTimeout = errors.New("fetch timed out")

// fetch fetches a URL, following redirects only to hosts that are allowed. The context bounds every request, and
// reading the body.
func (l *loader) fetch(ctx context.Context, target *url.URL) ([]byte, string, bool, *unloadable) {
	for range maxRedirects + 1 {
		if !l.isAllowed(target) {
			return nil, "", false, &unloadable{cause: nil, reason: target.Host + " is not an allowed host"}
		}

		response, err := l.get(ctx, target)
		if err != nil {
			return nil, "", false, &unloadable{cause: err, reason: err.Error()}
		}

		// The client fails on a redirect to an invalid URL, so one that doesn't parse here isn't a redirect
		next, err := target.Parse(response.Header.Get("Location"))
		if err != nil || response.Header.Get("Location") == "" ||
			!slices.Contains([]int{301, 302, 303, 307, 308}, response.StatusCode) {
			return l.body(target, response)
		}

		_ = response.Body.Close()

		if next.Scheme != schemeHTTP && next.Scheme != schemeHTTPS {
			return nil, "", false, &unloadable{cause: nil, reason: "redirected to a " + next.Scheme + ": URI"}
		}

		target = next
	}

	return nil, "", false, &unloadable{cause: nil, reason: "too many redirects"}
}

func (l *loader) get(ctx context.Context, target *url.URL) (*http.Response, error) {
	request := (&http.Request{ //nolint:exhaustruct_v5 // A GET without a body
		Method: http.MethodGet,
		URL:    target,
		Header: http.Header{"Accept": {"application/schema+json, application/json, application/yaml;q=0.9"}},
	}).WithContext(ctx)

	response, err := l.client.Do(request)
	if err != nil {
		return nil, fmt.Errorf("fetch %s: %w", target, err)
	}

	return response, nil
}

// body reads a response, and returns its text, its URL, and whether it is YAML.
func (l *loader) body(target *url.URL, response *http.Response) ([]byte, string, bool, *unloadable) {
	defer response.Body.Close()

	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return nil, "", false, &unloadable{cause: nil, reason: fmt.Sprintf("HTTP %d", response.StatusCode)}
	}

	text, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, "", false, &unloadable{cause: err, reason: err.Error()}
	}

	isYAML := yamlPath.MatchString(target.Path) ||
		strings.Contains(strings.ToLower(response.Header.Get("Content-Type")), "yaml")

	return text, target.String(), isYAML, nil
}

// schemaResource makes a loaded schema a resource, to embed.
//
// Its `$id`, if any, is its base URI. Otherwise the URI it was read from, after redirects, is (RFC 3986, section
// 5.1.3), which it is given as its `$id`, so it can be embedded in another document, and still resolve its own
// references. A boolean schema is the object schema of the same meaning. A file without a `$schema` is read in the
// input's dialect.
func schemaResource(parsed jsonv.Value, readURI string, isInputDraft04 bool) (*jsonv.Object, *unloadable) {
	if boolean, isBoolean := parsed.(bool); isBoolean {
		schema := jsonv.NewObject()
		if !boolean {
			schema.Set("not", jsonv.NewObject())
		}

		parsed = schema
	}

	schema, isSchema := parsed.(*jsonv.Object)
	if !isSchema {
		return nil, &unloadable{cause: nil, reason: "not a schema"}
	}

	isDraft04, isDeclared := declaresDraft04(schema)
	if !isDeclared {
		isDraft04 = isInputDraft04
	}

	resource := cloneObject(schema)
	idValue, hasID := schema.Get(idKeywordOf(schema, isDraft04))

	idString, isString := idValue.(string)
	switch {
	case isString && strings.HasPrefix(idString, "#"):
		// Draft 7 names a plain anchor with `$id`, which can't name the schema's resource
		resource.Set("$id", readURI)
		resource.Set("$anchor", idString[1:])
	case hasID:
		resource.Set("$id", idValue)
	default:
		resource.Set("$id", readURI)
	}

	return resource, nil
}

// aliasOf is a schema at uri, a URI references may use (e.g. the one a file was loaded from), that is the resource
// whose absolute `$id` is target.
func aliasOf(uri, target string) embedded {
	alias := jsonv.NewObject()
	alias.Set("$id", uri)
	alias.Set("$ref", target)

	return embedded{schema: alias, isAlias: true}
}

func cloneObject(object *jsonv.Object) *jsonv.Object {
	clone := jsonv.NewObject()

	for _, key := range object.Keys() {
		value, _ := object.Get(key)
		clone.Set(key, value)
	}

	return clone
}

// embed returns a copy of the input with the resources added to its `$defs`, or an OpenAPI document's
// `components.schemas`, and the JSON Pointers of the aliases among them.
func embed(input *jsonv.Object, resources []embedded, isDocument bool) (*jsonv.Object, map[string]bool) {
	parent, key, containerPointer := input, keywordDefs, "#/"+keywordDefs

	if isDocument {
		parent, key, containerPointer = jsonv.NewObject(), "schemas", "#/components/schemas"

		if components, ok := input.Get("components"); ok {
			// Load checked its components are an object
			parent = cloneObject(components.(*jsonv.Object)) //nolint:forcetypeassert // Checked by Load
		}
	}

	container := jsonv.NewObject()

	existing, _ := parent.Get(key)
	if defs, ok := existing.(*jsonv.Object); ok {
		container = cloneObject(defs)
	}

	taken := map[string]bool{}
	for _, key := range container.Keys() {
		taken[key] = true
	}

	aliases := map[string]bool{}

	for _, resource := range resources {
		name := resourceName(resource.schema, taken)
		taken[name] = true
		container.Set(name, resource.schema)

		if resource.isAlias {
			aliases[childPointer(containerPointer, name)] = true
		}
	}

	parent.Set(key, container)

	if !isDocument {
		return parent, aliases
	}

	bundled := cloneObject(input)
	bundled.Set("components", parent)

	return bundled, aliases
}

// resourceName names an embedded resource, which names its type: its `title`, else its file name, unique among taken.
func resourceName(resource *jsonv.Object, taken map[string]bool) string {
	id, _ := resource.Get("$id")
	parsed, _ := url.Parse(id.(string)) //nolint:forcetypeassert // Every resource is given a URI

	base, _, _ := strings.Cut(path.Base(parsed.Path), ".")
	if base == "" || base == "/" {
		base = "Schema"
	}

	if title, ok := resource.Get("title"); ok {
		if titleString, isString := title.(string); isString {
			base = titleString
		}
	}

	name := base
	for suffix := 2; taken[name]; suffix++ {
		name = fmt.Sprintf("%s %d", base, suffix)
	}

	return name
}
