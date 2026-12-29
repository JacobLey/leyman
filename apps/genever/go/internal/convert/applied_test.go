package convert_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/gerr"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// withDefinitions is a schema of keywords, with a definition Base of an object with an `id`, and any others.
func withDefinitions(keywords, others string) string {
	return `{ ` + keywords + `, "$defs": { "Base": { "type": "object", "properties": { "id": { "type": "string" } } }` +
		others + ` } }`
}

// A required key may be declared by any schema of the same value, which gives its type.
func TestRequiredDeclared(t *testing.T) {
	t.Parallel()

	required := open(property("id", false, model.UnknownType))
	tightened := model.Intersection(required, model.Reference("Base"))
	xKey := model.Template([]model.TemplatePart{{IsString: false, Text: "x-"}, {IsString: true, Text: ""}})
	number := model.Union(model.StringType, model.NumberType)

	runTypeCases(t, map[string]typeCase{
		"by a $ref beside it":       {tightened, withDefinitions(`"$ref": "#/$defs/Base", "required": ["id"]`, "")},
		"by a $ref in allOf":        {model.Intersection(model.Reference("Base"), required), withDefinitions(`"allOf": [{ "$ref": "#/$defs/Base" }, { "required": ["id"] }]`, "")},
		"by a $ref after it":        {tightened, withDefinitions(`"allOf": [{ "required": ["id"] }, { "$ref": "#/$defs/Base" }]`, "")},
		"by a $ref in its allOf":    {tightened, withDefinitions(`"allOf": [{ "$ref": "#/$defs/Base" }], "required": ["id"]`, "")},
		"by a $ref of a parent":     {model.Intersection(model.Reference("Base"), required), withDefinitions(`"allOf": [{ "allOf": [{ "$ref": "#/$defs/Base" }] }, { "allOf": [{ "required": ["id"] }] }]`, "")},
		"by a typed allOf member":   {model.Intersection(model.Reference("Base"), open(property("a", false, model.NumberType), property("id", false, model.UnknownType))), withDefinitions(`"allOf": [{ "$ref": "#/$defs/Base" }, { "type": "object", "properties": { "a": { "type": "number" } }, "required": ["id", "a"] }]`, "")},
		"by the members of anyOf":   {model.Intersection(required, model.Union(open(property("id", true, model.StringType)), open(property("id", true, model.NumberType)))), `{ "anyOf": [{ "type": "object", "properties": { "id": { "type": "string" } } }, { "type": "object", "properties": { "id": { "type": "number" } } }], "required": ["id"] }`},
		"by then":                   {required, `{ "type": "object", "if": { "minProperties": 2 }, "then": { "properties": { "id": { "type": "string" } } }, "required": ["id"] }`},
		"by additionalProperties":   {own([]model.Property{property("a", false, model.StringType)}, index(model.StringType, model.StringType)), `{ "type": "object", "additionalProperties": { "type": "string" }, "required": ["a"] }`},
		"by patternProperties":      {own([]model.Property{property("x-a", false, model.NumberType), property("z", false, model.NullType)}, index(xKey, number), index(model.StringType, model.Union(model.NumberType, model.NullType)), index(model.StringType, model.NullType)), `{ "type": "object", "patternProperties": { "^x-": { "type": ["string", "number"] }, "^x-[a-z]+$": { "type": ["number", "null"] } }, "additionalProperties": { "type": "null" }, "required": ["x-a", "z"] }`},
		"by a pattern of one key":   {own([]model.Property{property("y", false, model.BooleanType)}, index(model.StringType, model.NullType)), `{ "type": "object", "patternProperties": { "^y$": { "type": "boolean" } }, "additionalProperties": { "type": "null" }, "required": ["y"] }`},
		"by a pattern beside false": {own([]model.Property{property("x-a", false, model.StringType)}, index(xKey, model.StringType)), `{ "type": "object", "patternProperties": { "^x-": { "type": "string" } }, "additionalProperties": false, "required": ["x-a"] }`},
		"by dependentSchemas":       {model.Intersection(required, model.Union(open(property("a", true, model.NeverType)), open(property("id", true, model.StringType)))), `{ "type": "object", "dependentSchemas": { "a": { "properties": { "id": { "type": "string" } } } }, "required": ["id"] }`},
		"by its own lookahead":      {own([]model.Property{property("a", false, model.UnknownType)}, index(model.StringType, model.NumberType), index(model.StringType, model.NullType)), `{ "type": "object", "patternProperties": { "^(?!b)": { "type": "number" } }, "additionalProperties": { "type": "null" }, "required": ["a"] }`},
		// Go's regexp can't tell whether it matches, so neither what the key's type is
		"by a lookahead": {open(property("a", false, model.UnknownType)), `{ "type": "object", "allOf": [{ "patternProperties": { "^(?!b)": true } }], "required": ["a"] }`},
	}, strict())
}

// Strict mode reports a required key that no schema of the same value declares.
func TestRequiredUndeclared(t *testing.T) {
	t.Parallel()

	for _, keywords := range []string{
		`"$ref": "#/$defs/Base"`,
		`"allOf": [{ "$ref": "#/$defs/Base" }]`,
		`"patternProperties": { "^x-": true }`,
		`"additionalProperties": true`,
		`"additionalProperties": {}`,
		// Declared, but only for values that don't have to be valid
		`"not": { "properties": { "b": true } }`,
		`"if": { "properties": { "b": true } }`,
		// It allows only its own keys
		`"additionalProperties": false, "allOf": [{ "properties": { "b": { "type": "string" } } }]`,
		`"allOf": [{ "properties": { "a": true }, "additionalProperties": false, "allOf": [{ "properties": { "b": true } }] }]`,
		// A schema that refers to itself
		`"anyOf": [{ "$ref": "#/$defs/Loop" }]`,
		// What would declare it is invalid
		`"allOf": [{ "$ref": "#/$defs/Missing" }]`,
		// A pattern no dialect reads, never read where `patternProperties` doesn't apply
		`"anyOf": [{ "type": "array", "patternProperties": { "(": true } }]`,
	} {
		schema := withDefinitions(`"type": "object", "required": ["b"], `+keywords,
			`, "Loop": { "anyOf": [{ "$ref": "#/$defs/Loop" }, { "$ref": "#/$defs/Base" }] }`)

		err := convertError(t, schema, strict())
		if !errors.Is(err, gerr.ErrStrictMode) || !strings.HasPrefix(err.Error(), `Required property "b" is not in "properties"`) {
			t.Errorf("%s: got %v", schema, err)
		}
	}
}

// A keyword of some types without a `type` applies to those the schemas beside it say.
func TestImpliedTypes(t *testing.T) {
	t.Parallel()

	nullable := model.Union(model.StringType, model.NullType)

	runTypeCases(t, map[string]typeCase{
		"of several types": {nullable, `{ "allOf": [{ "type": ["string", "null"] }, { "minLength": 1 }] }`},
		"of branches":      {nullable, `{ "anyOf": [{ "type": "string" }, { "allOf": [{ "type": "null" }] }, { "type": "string" }], "minLength": 1 }`},
		"of a $ref":        {model.Intersection(model.StringType, model.Reference("A")), `{ "$ref": "#/$defs/A", "minLength": 1, "$defs": { "A": { "type": "string" } } }`},
	}, strict())
	runTypeCases(t, map[string]typeCase{
		"of a nullable schema": {nullable, `{ "allOf": [{ "type": "string", "nullable": true }, { "minLength": 1 }] }`},
	}, openAPI30())
}

// Strict mode reports a keyword of some types if no schema beside it says which it has.
func TestNoImpliedTypes(t *testing.T) {
	t.Parallel()

	for _, referenced := range []string{
		`{ "description": "Any value" }`,
		`{ "type": "text" }`,
		`{ "$ref": "#/$defs/A" }`,
		`{ "$ref": "#/$defs/Missing" }`,
		`{ "anyOf": [{ "type": "string" }, true] }`,
		`true`,
	} {
		err := convertError(t, `{ "$ref": "#/$defs/A", "minLength": 1, "$defs": { "A": `+referenced+` } }`, strict())
		if !errors.Is(err, gerr.ErrStrictMode) ||
			err.Error() != `"minLength" only applies to type "string", but the schema has no type (at #/minLength)` {
			t.Errorf("%s: got %v", referenced, err)
		}
	}
}
