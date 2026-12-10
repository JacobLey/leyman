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

// TestRefSiblingsIgnored checks the keywords beside a `$ref` are ignored in a draft before 2019-09, and in OpenAPI 3.0,
// where the `$ref` replaces the whole schema.
func TestRefSiblingsIgnored(t *testing.T) {
	t.Parallel()

	typed := `"type": "object", "properties": { "a": { "$ref": "#/definitions/N", "type": "string" } },
		"definitions": { "N": { "type": "number" } }`
	openN := open(property("a", true, model.Reference("N")))
	closedS := object(property("a", true, model.Reference("S")))

	runTypeCases(t, map[string]typeCase{
		"draft-07": {openN, `{ "$schema": "http://json-schema.org/draft-07/schema#", ` + typed + ` }`},
		"draft-06": {openN, `{ "$schema": "http://json-schema.org/draft-06/schema#", ` + typed + ` }`},
		"draft-04": {openN, `{ "$schema": "https://json-schema.org/draft-04/schema", ` + typed + ` }`},
		"each of them": {
			object(property("a", true, model.Reference("O"))),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "additionalProperties": false,
				"properties": {
					"a": {
						"$ref": "#/definitions/O", "type": "object", "properties": { "b": { "type": "string" } },
						"required": ["b"], "additionalProperties": false, "enum": [{ "b": "x" }],
						"allOf": [{ "minProperties": 1 }], "discriminator": { "propertyName": "b" }, "not": {}
					}
				},
				"definitions": { "O": { "type": "object", "properties": { "c": { "type": "number" } } } }
			}`,
		},
		"at the root": {
			model.Reference("S"),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "$ref": "#/definitions/S", "maxLength": 2,
				"const": "x", "definitions": { "S": { "type": "string" } }
			}`,
		},
		"inside one of them": {
			object(property("a", true, closedS)),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "additionalProperties": false,
				"properties": {
					"a": {
						"type": "object", "additionalProperties": false,
						"properties": { "a": { "$ref": "#/definitions/S", "enum": ["x"] } }
					}
				},
				"definitions": { "S": { "type": "string" } }
			}`,
		},
	}, lax())

	openAPI := lax()
	openAPI.Dialect = convert.OpenAPI30
	expectRoot(t, `{
		"type": "object", "additionalProperties": false,
		"properties": { "a": { "$ref": "#/definitions/S", "enum": ["x"], "nullable": true } },
		"definitions": { "S": { "type": "string" } }
	}`, openAPI, closedS)
}

// TestRefSiblingsApplied checks the keywords beside a `$ref` apply in 2020-12, and in the drafts genever doesn't tell
// apart from it.
func TestRefSiblingsApplied(t *testing.T) {
	t.Parallel()

	enum := `"type": "object", "additionalProperties": false,
		"properties": { "a": { "$ref": "#/$defs/S", "enum": ["x"] } }, "$defs": { "S": { "type": "string" } }`
	enumA := object(property("a", true, model.Intersection(model.Literal("x"), model.Reference("S"))))

	runTypeCases(t, map[string]typeCase{
		"without a $schema": {enumA, `{ ` + enum + ` }`},
		"2019-09":           {enumA, `{ "$schema": "https://json-schema.org/draft/2019-09/schema", ` + enum + ` }`},
		"2020-12 inside draft-07": {
			object(property("a", true, model.Reference("A"))),
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "additionalProperties": false,
				"properties": { "a": { "$ref": "#/definitions/A" } },
				"definitions": {
					"A": { "$schema": "https://json-schema.org/draft/2020-12/schema", "$ref": "#/definitions/S", "enum": ["x"] },
					"S": { "type": "string" }
				}
			}`,
		},
	}, strict())
}

// TestRefSiblingsStrict checks strict mode fails on a keyword beside a `$ref` that the schema's dialect ignores, in key
// order, but not on annotations and the keywords that name the schema or hold others.
func TestRefSiblingsStrict(t *testing.T) {
	t.Parallel()

	for _, testCase := range []struct {
		schema  string
		options convert.Options
		message string
		pointer string
	}{
		{
			`{
				"$schema": "http://json-schema.org/draft-07/schema#", "type": "object",
				"properties": { "a": { "$ref": "#/definitions/S", "title": "A", "minLength": 1, "maxLength": 2 } },
				"definitions": { "S": { "type": "string" } }
			}`,
			strict(),
			`Keyword "maxLength" beside "$ref" is ignored in draft-07`,
			"#/properties/a/maxLength",
		},
		{
			`{
				"type": "object", "properties": { "a": { "$ref": "#/definitions/S", "nullable": true } },
				"definitions": { "S": { "type": "string" } }
			}`,
			openAPI30(),
			`Keyword "nullable" beside "$ref" is ignored in OpenAPI 3.0`,
			"#/properties/a/nullable",
		},
	} {
		err := convertError(t, testCase.schema, testCase.options)
		if !errors.Is(err, gerr.ErrStrictMode) || err.Message != testCase.message || err.Pointer != testCase.pointer {
			t.Errorf("got %v", err)
		}
	}

	expectRoot(t, `{
		"$schema": "http://json-schema.org/draft-07/schema#", "$id": "https://example.test/schema.json",
		"$comment": "a string", "$ref": "#/definitions/S", "title": "A", "description": "A string", "default": "x",
		"examples": ["x"], "readOnly": true, "writeOnly": false, "deprecated": false, "x-a": 1,
		"definitions": { "S": { "type": "string" } }
	}`, strict(), model.Reference("S"))
	expectRoot(t, `{
		"type": "object", "additionalProperties": false,
		"properties": {
			"a": {
				"$ref": "#/definitions/S", "example": "x", "externalDocs": { "url": "https://example.test" },
				"xml": { "name": "a" }
			}
		},
		"definitions": { "S": { "type": "string" } }
	}`, openAPI30(), object(property("a", true, model.Reference("S"))))
}
