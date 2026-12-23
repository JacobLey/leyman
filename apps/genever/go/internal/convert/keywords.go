package convert

// A jsonType is a value of the JSON Schema `type` keyword.
type jsonType string

// JSON types.
const (
	typeArray   jsonType = "array"
	typeBoolean jsonType = "boolean"
	typeInteger jsonType = "integer"
	typeNull    jsonType = "null"
	typeNumber  jsonType = "number"
	typeObject  jsonType = "object"
	typeString  jsonType = "string"
)

// The keywords more than one table or step names.
const (
	keywordAdditionalItems       = "additionalItems"
	keywordAdditionalProperties  = "additionalProperties"
	keywordUnevaluatedProperties = "unevaluatedProperties"
	keywordOneOf                 = "oneOf"
	keywordAnyOf                 = "anyOf"
	keywordAllOf                 = "allOf"
	keywordDefs                  = "$defs"
	keywordDependencies          = "dependencies"
	keywordDependentRequired     = "dependentRequired"
	keywordDependentSchemas      = "dependentSchemas"
	keywordElse                  = "else"
	keywordExclusiveMaximum      = "exclusiveMaximum"
	keywordExclusiveMinimum      = "exclusiveMinimum"
	keywordItems                 = "items"
	keywordMaxItems              = "maxItems"
	keywordMaximum               = "maximum"
	keywordMinItems              = "minItems"
	keywordMinimum               = "minimum"
	keywordPrefixItems           = "prefixItems"
	keywordThen                  = "then"
)

// jsonTypes lists every JSON type, in the order errors name them.
//
//nolint:gochecknoglobals // Never changed
var jsonTypes = []jsonType{typeArray, typeBoolean, typeInteger, typeNull, typeNumber, typeObject, typeString}

// everyType is every JSON type a schema without `type` accepts. `integer` is left out, as `number` includes it.
//
//nolint:gochecknoglobals // Never changed
var everyType = []jsonType{typeArray, typeBoolean, typeNull, typeNumber, typeObject, typeString}

// typeKeywords are the keywords that only apply to values of some types, e.g. `maxLength` only constrains strings.
// `integer` shares the keywords of `number`. JSON Schema's own formats are of strings, and OpenAPI's `int32`, `int64`,
// `float` and `double` of numbers (https://spec.openapis.org/oas/v3.1.0#data-types).
//
//nolint:gochecknoglobals // Never changed
var typeKeywords = map[string][]jsonType{
	"contentEncoding":            {typeString},
	"contentMediaType":           {typeString},
	"contentSchema":              {typeString},
	"format":                     {typeString, typeNumber},
	"maxLength":                  {typeString},
	"minLength":                  {typeString},
	"pattern":                    {typeString},
	keywordExclusiveMaximum:      {typeNumber},
	keywordExclusiveMinimum:      {typeNumber},
	keywordMaximum:               {typeNumber},
	keywordMinimum:               {typeNumber},
	"multipleOf":                 {typeNumber},
	keywordAdditionalProperties:  {typeObject},
	keywordDependencies:          {typeObject},
	keywordDependentRequired:     {typeObject},
	keywordDependentSchemas:      {typeObject},
	"maxProperties":              {typeObject},
	"minProperties":              {typeObject},
	"patternProperties":          {typeObject},
	"properties":                 {typeObject},
	"propertyNames":              {typeObject},
	"required":                   {typeObject},
	keywordUnevaluatedProperties: {typeObject},
	keywordAdditionalItems:       {typeArray},
	"contains":                   {typeArray},
	keywordItems:                 {typeArray},
	"maxContains":                {typeArray},
	keywordMaxItems:              {typeArray},
	"minContains":                {typeArray},
	keywordMinItems:              {typeArray},
	keywordPrefixItems:           {typeArray},
	"unevaluatedItems":           {typeArray},
	"uniqueItems":                {typeArray},
}

// genericKeywords are the keywords that apply to values of any type.
//
//nolint:gochecknoglobals // Never changed
var genericKeywords = setOf(
	"$anchor", "$comment", "$defs", "$dynamicAnchor", "$id", "$recursiveAnchor", "$ref", "$schema", "$vocabulary",
	"definitions", "default", "deprecated", "description", "examples", "readOnly", "title", "writeOnly", "const",
	"enum", "type", keywordAllOf, keywordAnyOf, keywordElse, "if", "not", keywordOneOf, keywordThen,
)

// unsupportedKeywords are keywords whose effect genever can't generate types for. They always fail, even outside
// strict mode, as ignoring them would loosen the type.
//
//nolint:gochecknoglobals // Never changed
var unsupportedKeywords = setOf("$dynamicRef", "$recursiveRef")

// approximateKeywords are the keywords whose effect a type only approximates: compositions (`oneOf` is converted as
// `anyOf`) and references.
//
//nolint:gochecknoglobals // Never changed
var approximateKeywords = setOf(
	"$dynamicRef", "$recursiveRef", "$ref", keywordAllOf, keywordAnyOf, keywordElse, "if", "not", keywordOneOf,
	keywordThen,
)

// newerKeywords are the keywords JSON Schema added in 2019-09 and 2020-12 that change the type (or that strict mode
// checks), which drafts before them and OpenAPI 3.0 (based on draft-04) don't have. Their validators ignore them, as
// Ajv's draft-07 vocabularies do, so genever does too:
// https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/draft7.ts#L8-L15.
// The keywords draft-06 and draft-07 added stay known in older drafts, as Ajv's applicator and validation vocabularies
// apply them in every draft.
//
//nolint:gochecknoglobals // Never changed
var newerKeywords = setOf(
	keywordDependentRequired, keywordDependentSchemas, "maxContains", "minContains", keywordPrefixItems, "unevaluatedItems",
	keywordUnevaluatedProperties,
)

// besideRefKeywords are the keywords strict mode allows beside a `$ref` in a dialect that ignores them (drafts before
// 2019-09 and OpenAPI 3.0): annotations, and keywords that name the schema or hold others rather than constrain the
// value. Ignoring them doesn't change the type, while any other keyword beside the `$ref` looks like it constrains the
// value, and doesn't.
//
//nolint:gochecknoglobals // Never changed
var besideRefKeywords = setOf(
	"$anchor", "$comment", keywordDefs, "$id", "$schema", "default", "definitions", "deprecated", "description",
	"example", "examples", "externalDocs", "id", "readOnly", "title", "writeOnly", "xml",
)

// openAPIKeywords are the keywords OpenAPI (3.0 and 3.1) adds to its schemas. None of them change the type.
//
//nolint:gochecknoglobals // Never changed
var openAPIKeywords = setOf("discriminator", "example", "externalDocs", "xml")

// openAPI30Keywords are the keywords only OpenAPI 3.0 has.
//
//nolint:gochecknoglobals // Never changed
var openAPI30Keywords = setOf("nullable")

func setOf(values ...string) map[string]bool {
	set := make(map[string]bool, len(values))
	for _, value := range values {
		set[value] = true
	}

	return set
}
