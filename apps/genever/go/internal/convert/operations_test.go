package convert_test

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/gerr"
	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// field is a property with its type first, as an operation's types are read.
func field(name string, typ *model.Type, optional bool) model.Property {
	return property(name, optional, typ)
}

// operationsDocument is an OpenAPI 3.1 document with paths, and components written as JSON members.
func operationsDocument(paths, components string) string {
	return `{"openapi": "3.1.0", "info": {"title": "API", "version": "1"}, "paths": ` + paths +
		`, "components": {` + components + `}}`
}

// namedTypes converts a document, and returns its types by name.
func namedTypes(t *testing.T, text string) map[string]convert.NamedType {
	t.Helper()

	converted, err := convertDocument(t, text)
	if err != nil {
		t.Fatalf("%s: %v", text, err)
	}

	types := make(map[string]convert.NamedType, len(converted))
	for _, named := range converted {
		types[named.Name] = named
	}

	return types
}

const usersPaths = `{
	"/users/{id}": {
		"parameters": [
			{"name": "id", "in": "path", "schema": {"type": "string"}},
			{"name": "trace", "in": "header", "schema": {"type": "string"}}
		],
		"get": {
			"operationId": "getUser",
			"summary": "Get a user",
			"description": "By id",
			"deprecated": true,
			"parameters": [
				{"name": "fields", "in": "query", "schema": {"type": "string"}},
				{"name": "page", "in": "query", "required": true, "schema": {"$ref": "#/components/schemas/Page"}},
				{"name": "trace", "in": "header", "required": true, "schema": {"type": "boolean"}},
				{"$ref": "#/components/parameters/Session"},
				{"name": "filter", "in": "query", "content": {"application/json": {"schema": {"type": "number"}}}},
				{"name": "raw", "in": "query"},
				{"name": "empty", "in": "query", "content": {}}
			],
			"responses": {
				"200": {"description": "The user", "headers": {"X-Rate": {"schema": {"type": "integer"}}}, "content": {"application/json": {"schema": {"$ref": "#/components/schemas/User"}}}},
				"204": {"description": "Nothing"},
				"304": {"content": {"text/plain": {}}},
				"default": {"$ref": "#/components/responses/Problem"}
			}
		},
		"put": {
			"operationId": "update-user",
			"requestBody": {"$ref": "#/components/requestBodies/Update"},
			"responses": {"2XX": {"content": {"application/json": {"schema": {"$ref": "#/components/schemas/User"}}}}}
		},
		"post": {"responses": {"201": {"content": {"application/json": {}}}}},
		"delete": {"operationId": 5}
	},
	"/notes": {
		"post": {"operationId": "addNote", "requestBody": {"content": {"application/json": {}}}},
		"put": {"operationId": "upload", "requestBody": {"content": {"text/plain": {}}}}
	}
}`

const usersComponents = `
	"schemas": {
		"User": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"], "additionalProperties": false},
		"Page": {"type": "integer", "default": 1}
	},
	"parameters": {"Session": {"name": "session", "in": "cookie", "schema": {"type": "string"}}},
	"responses": {"Problem": {"description": "A problem", "content": {"application/json": {"schema": {"type": "string"}}}}},
	"requestBodies": {"Update": {"required": true, "content": {"application/json": {"schema": {"type": "boolean"}}}}}
`

// input is an operation's input, or one of its locations, which keeps keys it doesn't declare without typing them.
func input(properties ...model.Property) *model.Type {
	return model.Object(properties, []model.Index{index(model.StringType, model.NeverType)})
}

// Each operation has a type for its input, and one for each of its JSON responses, named after its operationId, or else
// its method and path.
func TestOperationTypes(t *testing.T) {
	t.Parallel()

	expectDocumentTypes(t, operationsDocument(usersPaths, usersComponents), []string{
		"Page", "User",
		"GetUserInput", "GetUserResponse200", "GetUserResponseDefault", "GetUserResult",
		"UpdateUserInput", "UpdateUserBody", "UpdateUserResponse2XX", "UpdateUserResult",
		// Without an operationId, or with one that is not a string
		"PostUsersIdInput", "PostUsersIdResponse201", "PostUsersIdResult", "DeleteUsersIdInput", "DeleteUsersIdResult",
		"UploadInput", "UploadResult", "AddNoteInput", "AddNoteBody", "AddNoteResult",
	}, map[string]*model.Type{
		"GetUserInput": input(
			field("path", input(field("id", model.StringType, false)), false),
			field("query", input(
				field("fields", model.StringType, true),
				field("page", model.Reference("Page"), false),
				field("filter", model.NumberType, true),
				field("raw", model.UnknownType, true),
				field("empty", model.UnknownType, true),
			), false),
			// Replaced by the operation's, where the path item's was
			field("header", input(field("trace", model.BooleanType, false)), false),
			field("cookie", input(field("session", model.StringType, true)), true),
		),
		"GetUserResponse200":     model.Reference("User"),
		"GetUserResponseDefault": model.StringType,
		"UpdateUserInput": input(
			field("body", model.Reference("UpdateUserBody"), false),
			field("path", input(field("id", model.StringType, false)), false),
			field("header", input(field("trace", model.StringType, true)), true),
		),
		"UpdateUserBody":        model.BooleanType,
		"UpdateUserResponse2XX": model.Reference("User"),
		"PostUsersIdInput": input(
			field("path", input(field("id", model.StringType, false)), false),
			field("header", input(field("trace", model.StringType, true)), true),
		),
		"PostUsersIdResponse201": model.UnknownType,
		"AddNoteInput":           input(field("body", model.Reference("AddNoteBody"), true)),
		"AddNoteBody":            model.UnknownType,
		"UploadInput":            input(),
	})
}

// The types are documented with what they are, then the operation's or response's own documentation.
func TestOperationDocs(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(usersPaths, usersComponents))

	input := types["GetUserInput"]
	if !strings.HasPrefix(input.Doc.Title, `GetUserInput is what a call to operation "getUser" sends`) ||
		input.Doc.Description != "Get a user\n\nBy id" || !input.Doc.Deprecated || input.Pointer != "#/paths/~1users~1%7Bid%7D/get" {
		t.Errorf("got %+v at %s", input.Doc, input.Pointer)
	}

	response := types["GetUserResponseDefault"]
	if response.Doc.Title != `GetUserResponseDefault is the JSON body of operation "getUser"'s default response.` ||
		response.Doc.Description != "A problem" || response.Pointer != "#/components/responses/Problem" {
		t.Errorf("got %+v at %s", response.Doc, response.Pointer)
	}
}

// An operation, or parameter, without documentation is documented only with what its type is.
func TestOperationWithoutDocs(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(usersPaths, usersComponents))

	if doc := types["UploadInput"].Doc; doc.Description != "" || doc.Deprecated {
		t.Errorf("got %+v", doc)
	}

	query := types["GetUserInput"].Type.Properties[1].Type
	if query.Properties[0].Doc != nil {
		t.Errorf("got %+v", query.Properties[0].Doc)
	}
}

// The types of operations are named after the components, and other named schemas, so they keep their names.
func TestOperationNames(t *testing.T) {
	t.Parallel()

	text := operationsDocument(`{
		"/a": {"get": {"operationId": "getA", "responses": {"200": {"content": {"application/json": {
			"schema": {"$ref": "#/$defs/GetAInput"}
		}}}}}},
		"/b": {"get": {"operationId": "get a"}}
	}`, `"schemas": {"GetAResponse200": {"type": "string"}}`)

	expectDocumentTypes(t, strings.TrimSuffix(text, "}")+`, "$defs": {"GetAInput": {"type": "number"}}}`, []string{
		"GetAInput", "GetAResponse200", "GetAInput2", "GetAResponse2002", "GetAResult", "GetAInput3", "GetAResult2",
	}, nil)
}

// A body is of `application/json`, or of a media type with its suffix, with parameters or not. Of several, it is any of
// them, as the TypeScript genever's is, and other content, even of a range that includes JSON, has no type.
func TestOperationMediaTypes(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(`{"/a": {"get": {"operationId": "a", "responses": {
		"200": {"content": {"application/json; charset=utf-8": {"schema": {"type": "string"}}, "text/plain": {}}},
		"400": {"content": {"application/problem+json": {"schema": {"type": "number"}}}},
		"404": {"content": {
			"application/problem+json;charset=utf-8": {"schema": {"type": "number"}},
			"Application/JSON": {"schema": {"type": "string"}}, "text/json": {"schema": {"type": "boolean"}}
		}},
		"500": {"content": {"*/*": {"schema": {"type": "string"}}, "application/xml": {}}}
	}}}}`, ""))

	for name, expected := range map[string]*model.Type{
		"AResponse200": model.StringType, "AResponse400": model.NumberType,
		"AResponse404": model.Union(model.StringType, model.NumberType),
	} {
		if got := types[name].Type; got == nil || got.Key() != expected.Key() {
			t.Errorf("%s is %v", name, got)
		}
	}

	if got := types["AResponse500"].Type; got != nil {
		t.Errorf("AResponse500 is %v", got)
	}
}

// A parameter's schema references are followed to one with a default, wherever they end.
func TestOperationParameterReferences(t *testing.T) {
	t.Parallel()

	expectDocumentTypes(t, operationsDocument(`{"/a": {"get": {"operationId": "a", "parameters": [
		{"name": "a", "in": "query", "schema": {"$ref": "#/components/schemas/A"}},
		{"name": "b", "in": "query", "schema": {"$ref": "#/components/schemas/B"}}
	]}}}`, `"schemas": {"A": {"$ref": "#/components/schemas/True"}, "True": true, "B": {"type": "string"}}`), []string{
		"A", "B", "True", "AInput", "AResult",
	}, nil)

	// References that only refer to each other are reported where the schema is converted
	_, err := convertDocument(t, operationsDocument(`{"/a": {"get": {"parameters": [
		{"name": "a", "in": "query", "schema": {"$ref": "#/components/schemas/A"}}
	]}}}`, `"schemas": {"A": {"$ref": "#/components/schemas/B"}, "B": {"$ref": "#/components/schemas/A"}}`))
	if err == nil {
		t.Error("expected an error")
	}
}

// The shared vectors' OpenAPI documents fail here as they do through genever, the kind of error at the same pointer.
func TestDocumentErrorVectors(t *testing.T) {
	t.Parallel()

	var cases map[string]map[string]struct {
		Schema  json.RawMessage `json:"schema"`
		Pointer string          `json:"pointer"`
	}
	if err := json.Unmarshal(errorVectors(t), &cases); err != nil {
		t.Fatal(err)
	}

	kinds := map[string]error{
		"invalid": gerr.ErrInvalidSchema, "strict": gerr.ErrStrictMode, "unsupported": gerr.ErrUnsupported,
	}

	for kind, byName := range cases {
		for name, item := range byName {
			if !strings.Contains(string(item.Schema), `"openapi"`) {
				continue
			}

			t.Run(kind+"/"+name, func(t *testing.T) {
				t.Parallel()

				_, err := convertDocument(t, string(item.Schema))

				var geneverError *gerr.Error
				if !errors.As(err, &geneverError) || !errors.Is(err, kinds[kind]) || geneverError.Pointer != item.Pointer {
					t.Errorf("got %v, expected %s at %s", err, kind, item.Pointer)
				}
			})
		}
	}
}

// errorVectors reads the error cases of the shared test vectors.
func errorVectors(t *testing.T) []byte {
	t.Helper()

	data, err := os.ReadFile(filepath.Join("..", "..", "..", "test-vectors", "out", "errors.json"))
	if err != nil {
		t.Fatal(err)
	}

	return data
}

// requestTypes converts a document with ParameterDefaults, and returns its types by name.
func requestTypes(t *testing.T, text string) map[string]convert.NamedType {
	t.Helper()

	value, err := jsonv.Parse([]byte(text))
	if err != nil {
		t.Fatal(err)
	}

	options := strict()
	options.Dialect = convert.OpenAPI31
	options.ParameterDefaults = true

	converted, err := convert.Document(value, options)
	if err != nil {
		t.Fatal(err)
	}

	types := make(map[string]convert.NamedType, len(converted))
	for _, named := range converted {
		types[named.Name] = named
	}

	return types
}

// With ParameterDefaults, each operation also has a Request type, documented like its input.
func TestOperationRequestDocs(t *testing.T) {
	t.Parallel()

	types := requestTypes(t, operationsDocument(usersPaths, usersComponents))

	request, input := types["GetUserRequest"], types["GetUserInput"]
	if request.Pointer != input.Pointer || !request.Doc.Deprecated || request.Doc.Title != `GetUserRequest is what a `+
		`handler of operation "getUser" gets, once a validator filled in its parameters' defaults.` {
		t.Errorf("got %+v at %s", request.Doc, request.Pointer)
	}

	// page has a default, by reference, but was already required, so the request is the input
	if expected := model.Reference("GetUserInput"); request.Type.Key() != expected.Key() {
		t.Errorf("got %s, expected %s", request.Type.Key(), expected.Key())
	}
}

// In a Request type, a parameter whose schema has a default is always set.
func TestOperationRequestDefaults(t *testing.T) {
	t.Parallel()

	types := requestTypes(t, operationsDocument(`{"/a": {"get": {"operationId": "a", "parameters": [
		{"name": "limit", "in": "query", "schema": {"type": "integer", "default": 10}},
		{"name": "q", "in": "query", "schema": {"type": "string"}}
	]}}}`, `"schemas": {}`))

	expected := input(field("query", input(
		field("limit", model.IntegerType, false),
		field("q", model.StringType, true),
	), false))
	if got := types["ARequest"].Type; got.Key() != expected.Key() {
		t.Errorf("got %s, expected %s", got.Key(), expected.Key())
	}

	if limit := types["AInput"].Type.Properties[0].Type.Properties[0]; !limit.Optional {
		t.Errorf("got %+v", limit)
	}
}

// An operation with an operationId keeps its name, even after one without whose method and path give the same.
func TestOperationIDPrecedence(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(
		`{"/a": {"get": {}}, "/b": {"get": {"operationId": "getA"}}}`, `"schemas": {}`,
	))
	if pointer := types["GetAInput"].Pointer; pointer != "#/paths/~1b/get" {
		t.Errorf("got %s", pointer)
	}

	if len(types) != 4 {
		t.Errorf("got %v", types)
	}
}

// An operation without an operationId, or with one without a letter or digit, is named and documented by its method and
// path, and an empty operationId is still one.
func TestOperationWithoutID(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(usersPaths, usersComponents))
	if title := types["PostUsersIdInput"].Doc.Title; title != `PostUsersIdInput is what a call to operation "POST /users/{id}" sends.` {
		t.Errorf("got %q", title)
	}

	expectDocumentTypes(t, operationsDocument(`{"/a": {"get": {"operationId": ""}}, "/": {"get": {}}}`, `"schemas": {}`),
		[]string{"GetAInput", "GetAResult", "GetInput", "GetResult"}, nil)

	_, err := convertDocument(t, operationsDocument(`{"/a": {"get": {"operationId": ""}, "put": {"operationId": ""}}}`, `"schemas": {}`))
	if !errors.Is(err, gerr.ErrInvalidSchema) {
		t.Errorf("got %v", err)
	}
}

// An operation's result has a field per response with a status, in status order, named after the status's reason
// phrase. A range's and default's field have a wrapper type, named after the other types.
func TestOperationResults(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(`{"/notes": {"get": {"operationId": "getNote", "responses": {
		"default": {"description": "A problem", "content": {"application/json": {"schema": {"type": "string"}}}},
		"5XX": {"description": "Down"},
		"x-internal": {}, "600": {}, "099": {}, "+42": {}, "4xx": {}, "2X": {}, "6XX": {}, "0XX": {},
		"422": {}, "4XX": {"$ref": "#/components/responses/Client"}, "306": {}, "299": {},
		"200": {"summary": "Found", "content": {"application/json": {"schema": {"type": "number"}}}},
		"204": {"content": {"text/plain": {}}}
	}}}}`, `"schemas": {"GetNoteResult": {"type": "string"}}, "responses": {"Client": {"description": "Wrong"}}`))

	result := types["GetNoteResult2"]
	if result.Type != nil || result.Pointer != "#/paths/~1notes/get" || result.Doc.Title != `GetNoteResult2 is a `+
		`response of operation "getNote": exactly one field is set, that of the status answered with.` {
		t.Errorf("got %+v", result)
	}

	got := make([]string, len(result.Result.Fields))
	for index, each := range result.Result.Fields {
		description := ""
		if each.Doc != nil {
			description = each.Doc.Title + each.Doc.Description
		}

		got[index] = strings.Join([]string{
			each.Name, each.Status, each.Body, each.Wrapper, strings.TrimPrefix(each.Pointer, "#/paths/~1notes/get"),
			description,
		}, " ")
	}

	expected := []string{
		"OK 200 GetNoteResponse200  /responses/200 Found",
		"NoContent 204   /responses/204 ",
		"Status299 299   /responses/299 ",
		"Status306 306   /responses/306 ",
		"UnprocessableContent 422   /responses/422 ",
		"Status4XX 4XX  GetNoteResult4XX #/components/responses/Client Wrong",
		"Status5XX 5XX  GetNoteResult5XX /responses/5XX Down",
		"Default default GetNoteResponseDefault GetNoteResultDefault /responses/default A problem",
	}
	if strings.Join(got, "\n") != strings.Join(expected, "\n") {
		t.Errorf("got\n%s", strings.Join(got, "\n"))
	}
}

// A code sorts before its range's field even where the range's place is the code itself (499 and 4XX, 599 and 5XX),
// whatever the sort: enough responses that it isn't an insertion sort.
func TestOperationResultsCodeBeforeItsRange(t *testing.T) {
	t.Parallel()

	types := namedTypes(t, operationsDocument(`{"/notes": {"get": {"operationId": "getNote", "responses": {
		"default": {}, "5XX": {}, "4XX": {}, "3XX": {}, "2XX": {}, "1XX": {},
		"599": {}, "499": {}, "399": {}, "299": {}, "199": {}, "200": {}, "400": {}, "500": {}
	}}}}`, ``))

	got := make([]string, len(types["GetNoteResult"].Result.Fields))
	for index, each := range types["GetNoteResult"].Result.Fields {
		got[index] = each.Status
	}

	if strings.Join(got, " ") != "199 1XX 200 299 2XX 399 3XX 400 499 4XX 500 599 5XX default" {
		t.Errorf("got %v", got)
	}
}
