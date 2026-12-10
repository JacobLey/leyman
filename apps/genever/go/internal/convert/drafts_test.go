package convert_test

import (
	"errors"
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/gerr"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// TestNewerKeywordsIgnored checks the keywords JSON Schema added in 2019-09 and 2020-12 are ignored in a draft before
// them, and in OpenAPI 3.0, as their validators ignore them.
func TestNewerKeywordsIgnored(t *testing.T) {
	t.Parallel()

	closed := `"type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false, "minProperties": 2`
	openA := open(property("a", true, model.StringType))

	runTypeCases(t, map[string]typeCase{
		"draft-07":              {openA, `{ "$schema": "http://json-schema.org/draft-07/schema#", ` + closed + ` }`},
		"draft-06":              {openA, `{ "$schema": "http://json-schema.org/draft-06/schema#", ` + closed + ` }`},
		"draft-04":              {openA, `{ "$schema": "https://json-schema.org/draft-04/schema", ` + closed + ` }`},
		"draft-07 hyper-schema": {openA, `{ "$schema": "https://json-schema.org/draft-07/hyper-schema#", ` + closed + ` }`},
		"each of them": {
			object(property("a", true, model.StringType), property("tuple", true, model.Array(model.NumberType))),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object",
				"properties": {
					"a": { "type": "string" },
					"tuple": {
						"type": "array", "prefixItems": [{ "type": "string" }], "items": { "type": "number" },
						"contains": { "type": "number" }, "minContains": 2, "maxContains": 1, "unevaluatedItems": false
					}
				},
				"dependentRequired": { "a": ["b"] }, "dependentSchemas": { "tuple": { "required": ["c"] } },
				"additionalProperties": false
			}`,
		},
		"inside one of them": {
			open(property("a", false, openA)),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "required": ["a"],
				"properties": { "a": { ` + closed + ` } }
			}`,
		},
	}, lax())

	openAPI := lax()
	openAPI.Dialect = convert.OpenAPI30
	expectRoot(t, `{ `+closed+` }`, openAPI, openA)
}

// TestNewerKeywordsRead checks the keywords JSON Schema added in 2019-09 and 2020-12 are read in 2020-12, and in the
// drafts genever doesn't tell apart from it.
func TestNewerKeywordsRead(t *testing.T) {
	t.Parallel()

	closed := `"type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false`
	closedA := object(property("a", true, model.StringType))

	runTypeCases(t, map[string]typeCase{
		"without a $schema": {closedA, `{ ` + closed + ` }`},
		"2019-09":           {closedA, `{ "$schema": "https://json-schema.org/draft/2019-09/schema", ` + closed + ` }`},
		"ends like draft-07": {
			closedA, `{ "$schema": "https://example.test/http://json-schema.org/draft-07/schema#", ` + closed + ` }`,
		},
		"2020-12 inside draft-07": {
			open(property("a", true, model.Reference("A"))),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object",
				"properties": { "a": { "$ref": "#/definitions/A" } },
				"definitions": { "A": { "$schema": "https://json-schema.org/draft/2020-12/schema", ` + closed + ` } }
			}`,
		},
		"the keywords draft-06 and draft-07 added": {
			model.Intersection(
				object(property("a", true, model.Literal("x")), property("b", true, model.Array(model.UnknownType))),
				model.Union(
					open(property("a", true, model.NeverType)),
					open(property("b", false, model.Array(model.UnknownType))),
				),
			),
			`{
				"$schema": "https://json-schema.org/draft-04/schema#", "type": "object",
				"properties": { "a": { "const": "x" }, "b": { "type": "array", "contains": { "type": "string" } } },
				"dependencies": { "a": ["b"] }, "propertyNames": { "enum": ["a", "b"] }, "additionalProperties": false
			}`,
		},
	}, lax())
}

// TestNewerKeywordsStrict checks strict mode fails on a keyword the schema's dialect lacks, as on any unknown keyword.
func TestNewerKeywordsStrict(t *testing.T) {
	t.Parallel()

	err := convertError(t, `{
		"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "unevaluatedProperties": false
	}`, strict())
	if !errors.Is(err, gerr.ErrStrictMode) || err.Pointer != "#/unevaluatedProperties" {
		t.Errorf("got %v at %q", err, err.Pointer)
	}

	err = convertError(t, `{ "type": "array", "prefixItems": [{ "type": "string" }] }`, openAPI30())
	if !errors.Is(err, gerr.ErrStrictMode) || err.Pointer != "#/prefixItems" {
		t.Errorf("got %v at %q", err, err.Pointer)
	}
}
