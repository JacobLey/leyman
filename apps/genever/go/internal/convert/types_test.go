package convert_test

import (
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/convert"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

type typeCase struct {
	want   *model.Type
	schema string
}

func runTypeCases(t *testing.T, cases map[string]typeCase, options convert.Options) {
	t.Helper()

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			t.Parallel()

			expectRoot(t, testCase.schema, options, testCase.want)
		})
	}
}

func template(prefix, suffix bool) *model.Type {
	var parts []model.TemplatePart
	if prefix {
		parts = append(parts, model.TemplatePart{IsString: true, Text: ""})
	}

	parts = append(parts, model.TemplatePart{IsString: false, Text: "abc"})

	if suffix {
		parts = append(parts, model.TemplatePart{IsString: true, Text: ""})
	}

	return model.Template(parts)
}

func TestPrimitives(t *testing.T) {
	t.Parallel()

	runTypeCases(t, map[string]typeCase{
		"string":          {model.StringType, `{ "type": "string" }`},
		"number":          {model.NumberType, `{ "type": "number" }`},
		"integer":         {model.IntegerType, `{ "type": "integer", "minimum": 0 }`},
		"fraction const":  {model.Literal(1.5), `{ "type": "number", "const": 1.5 }`},
		"huge integer":    {model.Literal(1e20), `{ "type": "integer", "const": 1e20 }`},
		"exact integers":  {model.Union(model.Literal(int64(9007199254740993)), model.Literal(9007199254740992.0)), `{ "type": "integer", "enum": [9007199254740993, 9007199254740992], "minimum": 9007199254740991 }`},
		"null enum":       {model.Union(model.NullType, model.Literal("a")), `{ "type": ["null", "string"], "enum": [null, "a"] }`},
		"bounds":          {model.NumberType, `{ "type": ["number", "integer"], "minimum": 1, "exclusiveMinimum": 1, "maximum": 4, "exclusiveMaximum": 3 }`},
		"one value":       {model.NumberType, `{ "type": "number", "minimum": 2, "maximum": 2 }`},
		"looser bounds":   {model.IntegerType, `{ "type": "integer", "exclusiveMinimum": 0, "minimum": 1, "maximum": 5, "exclusiveMaximum": 9 }`},
		"equal bounds":    {model.IntegerType, `{ "type": "integer", "minimum": 1, "exclusiveMinimum": 1, "maximum": 3, "exclusiveMaximum": 3 }`},
		"boolean":         {model.BooleanType, `{ "type": "boolean" }`},
		"null":            {model.NullType, `{ "type": "null" }`},
		"array of types":  {model.Union(model.StringType, model.NullType), `{ "type": ["string", "null"] }`},
		"integer number":  {model.NumberType, `{ "type": ["integer", "number"] }`},
		"true":            {model.UnknownType, `true`},
		"false":           {model.NeverType, `false`},
		"empty schema":    {model.UnknownType, `{ "description": "Anything" }`},
		"starts with":     {template(false, true), `{ "type": "string", "pattern": "^abc" }`},
		"ends with":       {template(true, false), `{ "type": "string", "pattern": "abc$" }`},
		"contains":        {template(true, true), `{ "type": "string", "pattern": "abc" }`},
		"exact":           {model.Literal("abc"), `{ "type": "string", "pattern": "^abc$" }`},
		"escaped":         {model.Template([]model.TemplatePart{{IsString: false, Text: "a.b-c$"}, {IsString: true, Text: ""}}), `{ "type": "string", "pattern": "^a\\.b\\x2dc\\$" }`},
		"bad hex escape":  {model.StringType, `{ "type": "string", "pattern": "^a\\xg1" }`},
		"short hex":       {model.StringType, `{ "type": "string", "pattern": "^a\\x2" }`},
		"class":           {model.StringType, `{ "type": "string", "pattern": "^\\d+" }`},
		"special":         {model.StringType, `{ "type": "string", "pattern": "^a.c" }`},
		"unicode escape":  {model.StringType, `{ "type": "string", "pattern": "^\\u0041" }`},
		"anchors alone":   {model.StringType, `{ "type": "string", "pattern": "^$" }`},
		"end anchor":      {model.StringType, `{ "type": "string", "pattern": "$" }`},
		"lookahead":       {model.StringType, `{ "type": "string", "pattern": "^(?=a)" }`},
		"backreference":   {model.StringType, `{ "type": "string", "pattern": "^(a)\\1" }`},
		"named group":     {model.StringType, `{ "type": "string", "pattern": "^(?<a>b)" }`},
		"modifier group":  {model.StringType, `{ "type": "string", "pattern": "^(?i:a)(?-m:b)(?s-i:c)(?i-:d)[(?U)]\\(?i" }`},
		"enum":            {model.Union(model.Literal("a"), model.Literal(1.0), model.Literal(true), model.NullType), `{ "enum": ["a", 1, true, null] }`},
		"object enum":     {model.Union(object(property("a", false, model.Tuple([]model.Element{element(false, model.Literal(1.0)), element(false, model.Literal("b"))}, nil))), model.Tuple(nil, nil)), `{ "enum": [{ "a": [1, "b"] }, []] }`},
		"typed enum":      {model.Union(model.Tuple([]model.Element{element(false, model.Literal(1.0))}, nil), object(property("a", false, model.NullType)), model.Literal(false)), `{ "type": ["array", "object", "boolean"], "enum": [[1], { "a": null }, false] }`},
		"empty enum":      {model.NeverType, `{ "enum": [] }`},
		"const":           {model.Literal("a"), `{ "const": "a" }`},
		"const null":      {model.NullType, `{ "const": null }`},
		"const and enum":  {model.Literal("a"), `{ "const": "a", "enum": ["a", "b"] }`},
		"integer const":   {model.Literal(2.0), `{ "type": "integer", "const": 2 }`},
		"infinite const":  {model.Literal(1.0), `{ "type": "number", "enum": [1, 1e400], "const": 1 }`},
		"infinite enum":   {model.Union(model.NumberType, model.Literal("a")), `{ "enum": [1e400, "a"] }`},
		"string integer":  {model.Literal("a"), `{ "type": ["string", "integer"], "const": "a" }`},
		"negative zero":   {model.NumberType, `{ "type": "number", "minimum": -0, "maximum": 0 }`},
		"exclusive lower": {model.NumberType, `{ "type": "number", "exclusiveMinimum": 1, "maximum": 2 }`},
	}, strict())
}

func TestArrays(t *testing.T) {
	t.Parallel()

	tuple := func(rest *model.Type, elements ...model.Element) *model.Type { return model.Tuple(elements, rest) }

	runTypeCases(t, map[string]typeCase{
		"items":               {model.Array(model.StringType), `{ "type": "array", "items": { "type": "string" } }`},
		"no items":            {model.Array(model.UnknownType), `{ "type": "array", "uniqueItems": true }`},
		"items false":         {tuple(nil), `{ "type": "array", "items": false }`},
		"minItems is untyped": {model.Array(model.StringType), `{ "type": "array", "items": { "type": "string" }, "minItems": 1 }`},
		"tuple":               {tuple(nil, element(false, model.StringType), element(false, model.NumberType)), `{ "type": "array", "prefixItems": [{ "type": "string" }, { "type": "number" }], "items": false, "minItems": 2 }`},
		"tuple with items":    {tuple(model.BooleanType, element(false, model.StringType)), `{ "type": "array", "prefixItems": [{ "type": "string" }], "items": { "type": "boolean" }, "minItems": 1 }`},
		"tuple no items":      {tuple(model.UnknownType, element(false, model.StringType)), `{ "type": "array", "prefixItems": [{ "type": "string" }], "minItems": 1 }`},
		"optional items":      {tuple(nil, element(false, model.StringType), element(true, model.Union(model.NumberType, model.NullType))), `{ "type": "array", "prefixItems": [{ "type": "string" }, { "type": ["number", "null"] }], "items": false, "minItems": 1 }`},
		"truncated":           {tuple(nil, element(false, model.StringType)), `{ "type": "array", "prefixItems": [{ "type": "string" }, true], "maxItems": 1, "minItems": 1 }`},
		"maxItems of prefix":  {tuple(nil, element(true, model.StringType)), `{ "type": "array", "prefixItems": [{ "type": "string" }], "items": { "type": "number" }, "maxItems": 1 }`},
		"maxItems 0":          {tuple(nil), `{ "type": "array", "items": { "type": "number" }, "maxItems": 0 }`},
		"maxItems beyond":     {tuple(model.NumberType, element(true, model.StringType)), `{ "type": "array", "prefixItems": [{ "type": "string" }], "items": { "type": "number" }, "maxItems": 2 }`},
		"draft 7":             {tuple(model.NullType, element(false, model.StringType), element(false, model.NumberType)), `{ "type": "array", "items": [{ "type": "string" }, { "type": "number" }], "additionalItems": { "type": "null" }, "minItems": 2 }`},
		"draft 7 no rest":     {tuple(model.UnknownType, element(false, model.StringType)), `{ "type": "array", "items": [{ "type": "string" }], "minItems": 1 }`},
		"contains":            {model.Array(model.UnknownType), `{ "type": "array", "contains": true, "minContains": 1, "maxContains": 2 }`},
		"maxContains alone":   {model.Array(model.UnknownType), `{ "type": "array", "maxContains": 0 }`},
	}, lax())
}

func TestObjects(t *testing.T) {
	t.Parallel()

	noKeys := object()
	xKey := model.Template([]model.TemplatePart{{IsString: false, Text: "x-"}, {IsString: true, Text: ""}})
	absent := func(name string) *model.Type { return open(property(name, true, model.NeverType)) }

	runTypeCases(t, map[string]typeCase{
		"properties":                       {open(property("a", false, model.StringType), property("b", true, model.NumberType)), `{ "type": "object", "properties": { "a": { "type": "string" }, "b": { "type": "number" } }, "required": ["a"] }`},
		"never property":                   {open(property("a", true, model.NeverType)), `{ "type": "object", "properties": { "a": false } }`},
		"any object":                       {model.ObjectType, `{ "type": "object" }`},
		"no properties":                    {noKeys, `{ "type": "object", "additionalProperties": false }`},
		"additional true":                  {own([]model.Property{property("a", true, model.StringType)}, index(model.StringType, model.UnknownType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": true }`},
		"additional false":                 {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false }`},
		"additional not":                   {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": { "not": {} } }`},
		"additional not true":              {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": { "not": true } }`},
		"additional contradiction":         {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": { "type": "string", "enum": [1] } }`},
		"additional not alone":             {noKeys, `{ "type": "object", "additionalProperties": { "not": {} } }`},
		"additional not names":             {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "propertyNames": { "enum": ["a", "b"] }, "additionalProperties": { "not": {} } }`},
		"record":                           {own(nil, index(model.StringType, model.NumberType)), `{ "type": "object", "additionalProperties": { "type": "number" } }`},
		"additional alone":                 {own([]model.Property{property("a", false, model.StringType)}, index(model.StringType, model.NumberType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "required": ["a"], "additionalProperties": { "type": "number" } }`},
		"pattern":                          {model.Object(nil, []model.Index{index(xKey, model.StringType), index(model.StringType, model.UnknownType)}), `{ "type": "object", "patternProperties": { "^x-": { "type": "string" } } }`},
		"exact pattern":                    {open(property("abc", true, model.StringType)), `{ "type": "object", "patternProperties": { "^abc$": { "type": "string" } } }`},
		"never pattern closed":             {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "patternProperties": { "^x-": false }, "additionalProperties": false }`},
		"never patterns closed":            {own([]model.Property{property("a", true, model.StringType)}, index(xKey, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "patternProperties": { "^y-": { "not": {} }, "^x-": { "type": "string" } }, "unevaluatedProperties": false }`},
		"never pattern open":               {model.Object([]model.Property{property("a", true, model.StringType)}, []model.Index{index(xKey, model.NeverType), index(model.StringType, model.UnknownType)}), `{ "type": "object", "properties": { "a": { "type": "string" } }, "patternProperties": { "^x-": false } }`},
		"pattern every key":                {own([]model.Property{property("a", true, model.StringType)}, index(model.StringType, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "patternProperties": { ".*": { "type": "string" }, "^x-": { "type": "string" } }, "additionalProperties": { "type": "number" } }`},
		"patterns every key":               {own(nil, index(model.StringType, model.StringType)), `{ "type": "object", "patternProperties": { "": { "type": ["string", "number"] }, "^.+$": { "type": ["string", "null"] } } }`},
		"pattern every key never":          {noKeys, `{ "type": "object", "patternProperties": { ".*": false } }`},
		"pattern every key names":          {object(property("a", true, model.StringType)), `{ "type": "object", "patternProperties": { ".*": { "type": "string" } }, "propertyNames": { "enum": ["a"] }, "additionalProperties": { "type": "number" } }`},
		"pattern empty key":                {model.Object(nil, []model.Index{index(model.StringType, model.StringType), index(model.StringType, model.UnknownType)}), `{ "type": "object", "patternProperties": { "^$": { "type": "string" } } }`},
		"pattern additional":               {own(nil, index(xKey, model.StringType), index(model.StringType, model.NumberType)), `{ "type": "object", "patternProperties": { "^x-": { "type": "string" } }, "additionalProperties": { "type": "number" } }`},
		"propertyNames":                    {own(nil, index(xKey, model.NumberType)), `{ "type": "object", "propertyNames": { "pattern": "^x-" }, "additionalProperties": { "type": "number" } }`},
		"name enum":                        {object(property("a", true, model.StringType), property("b", true, model.NumberType), property("c", true, model.NumberType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "propertyNames": { "enum": ["a", "b", "c"] }, "additionalProperties": { "type": "number" } }`},
		"name a pattern matches":           {own([]model.Property{property("x-a", true, model.Union(model.NumberType, model.StringType)), property("x-c", true, model.Union(model.NumberType, model.StringType))}, index(xKey, model.StringType)), `{ "type": "object", "patternProperties": { "^x-": { "type": "string" } }, "propertyNames": { "enum": ["x-a", "x-c"] }, "additionalProperties": { "type": "number" } }`},
		"name no pattern matches":          {own([]model.Property{property("ya", true, model.NumberType)}, index(xKey, model.StringType)), `{ "type": "object", "patternProperties": { "^x-": { "type": "string" } }, "propertyNames": { "enum": ["ya"] }, "additionalProperties": { "type": "number" } }`},
		"name any pattern":                 {own([]model.Property{property("x1", true, model.Union(model.StringType, model.NumberType))}, index(model.StringType, model.NumberType)), `{ "type": "object", "patternProperties": { "[a-z]{2}": { "type": "number" } }, "propertyNames": { "enum": ["x1"] }, "additionalProperties": { "type": "string" } }`},
		"names patterns end with, contain": {own([]model.Property{property("ab", true, model.Union(model.StringType, model.NullType)), property("ba", true, model.Union(model.StringType, model.BooleanType, model.NullType))}, index(model.Template([]model.TemplatePart{{IsString: true, Text: ""}, {IsString: false, Text: "a"}}), model.BooleanType), index(model.Template([]model.TemplatePart{{IsString: true, Text: ""}, {IsString: false, Text: "b"}, {IsString: true, Text: ""}}), model.NullType)), `{ "type": "object", "patternProperties": { "a$": { "type": "boolean" }, "b": { "type": "null" } }, "propertyNames": { "enum": ["ab", "ba"] }, "additionalProperties": { "type": "string" } }`},
		"name intersection":                {own(nil, index(model.StringType, model.UnknownType)), `{ "type": "object", "propertyNames": { "maxLength": 3, "allOf": [{ "pattern": "^a" }, { "pattern": "b$" }] }, "additionalProperties": true }`},
		"names true":                       {own(nil, index(model.StringType, model.NumberType)), `{ "type": "object", "propertyNames": true, "additionalProperties": { "type": "number" } }`},
		"names false":                      {noKeys, `{ "type": "object", "propertyNames": false, "additionalProperties": { "type": "number" } }`},
		"names not strings":                {noKeys, `{ "type": "object", "propertyNames": { "type": "string", "enum": [1] } }`},
		"name enum open":                   {model.Object([]model.Property{property("a", true, model.StringType), property("b", true, model.UnknownType)}, nil), `{ "type": "object", "properties": { "a": { "type": "string" } }, "propertyNames": { "enum": ["a", "b"] } }`},
		"names false open":                 {model.Object([]model.Property{property("a", true, model.StringType)}, nil), `{ "type": "object", "properties": { "a": { "type": "string" } }, "propertyNames": false }`},
		"names no additional":              {model.Object([]model.Property{property("a", true, model.UnknownType)}, []model.Index{index(model.Template([]model.TemplatePart{{IsString: false, Text: "a"}, {IsString: true, Text: ""}}), model.UnknownType)}), `{ "type": "object", "properties": { "a": true }, "propertyNames": { "pattern": "^a" } }`},
		"required in allOf":                {model.Intersection(open(property("a", true, model.StringType)), open(property("a", false, model.StringType))), `{ "type": "object", "properties": { "a": { "type": "string" } }, "allOf": [{ "required": ["a"] }] }`},
		"required undeclared":              {open(property("a", false, model.UnknownType)), `{ "type": "object", "required": ["a"] }`},
		"dependentRequired":                {model.Intersection(open(property("a", true, model.StringType), property("b", true, model.NumberType)), model.Union(absent("a"), open(property("b", false, model.NumberType)))), `{ "type": "object", "properties": { "a": { "type": "string" }, "b": { "type": "number" } }, "dependentRequired": { "a": ["b"] } }`},
		"undeclared dependent":             {model.Intersection(open(property("a", true, model.StringType)), model.Union(absent("a"), open(property("b", false, model.UnknownType)))), `{ "type": "object", "properties": { "a": { "type": "string" } }, "dependentRequired": { "a": ["b"] } }`},
		"dependentSchemas":                 {model.Intersection(open(property("a", true, model.StringType), property("b", true, model.NumberType)), model.Union(absent("a"), open(property("b", false, model.NumberType)))), `{ "type": "object", "properties": { "a": { "type": "string" }, "b": { "type": "number" } }, "dependentSchemas": { "a": { "required": ["b"] } } }`},
		"dependencies":                     {model.Intersection(open(property("a", true, model.StringType), property("c", true, model.BooleanType)), model.Union(absent("a"), open(property("c", false, model.BooleanType))), model.Union(absent("c"), open(property("a", false, model.StringType)))), `{ "type": "object", "properties": { "a": { "type": "string" }, "c": { "type": "boolean" } }, "dependencies": { "a": ["c"], "c": { "required": ["a"] } } }`},
		"empty dependent":                  {model.Intersection(open(), model.Union(absent("a"), open())), `{ "type": "object", "dependentRequired": { "a": [] } }`},
		"dependent of nothing":             {model.Intersection(open(), absent("a")), `{ "type": "object", "dependentSchemas": { "a": false } }`},
		"escaped pointer":                  {open(property("a/b~c", true, model.StringType)), `{ "type": "object", "properties": { "a/b~c": { "type": "string" } } }`},
	}, lax())
}

func TestUnevaluatedProperties(t *testing.T) {
	t.Parallel()

	noKeys := object()
	xKey := model.Template([]model.TemplatePart{{IsString: false, Text: "x-"}, {IsString: true, Text: ""}})
	absent := func(name string) *model.Type { return open(property(name, true, model.NeverType)) }

	runTypeCases(t, map[string]typeCase{
		"unevaluated false":                 {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false }`},
		"unevaluated alone":                 {noKeys, `{ "type": "object", "unevaluatedProperties": false }`},
		"unevaluated not":                   {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": {} } }`},
		"unevaluated not true":              {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": true } }`},
		"unevaluated not of something":      {open(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": { "type": "string" } } }`},
		"unevaluated member additional not": {model.Intersection(evaluated(property("b", true, model.NumberType)), model.Reference("D")), `{ "$defs": { "D": { "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": { "not": {} } } }, "type": "object", "properties": { "b": { "type": "number" } }, "$ref": "#/$defs/D", "unevaluatedProperties": false }`},
		"unevaluated member not":            {model.Intersection(evaluated(property("b", true, model.NumberType)), model.Reference("D")), `{ "$defs": { "D": { "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": {} } } }, "type": "object", "properties": { "b": { "type": "number" } }, "$ref": "#/$defs/D", "unevaluatedProperties": false }`},
		"unevaluated allOf":                 {model.Intersection(evaluated(property("b", true, model.NumberType), property("a", true, model.StringType)), model.Reference("C")), `{ "$defs": { "C": { "type": "object", "properties": { "c": { "type": "boolean" } } } }, "type": "object", "properties": { "b": { "type": "number" } }, "allOf": [{ "properties": { "a": { "type": "string" } } }, true, { "$ref": "#/$defs/C" }, { "$ref": "#/$defs/C" }], "unevaluatedProperties": false }`},
		"unevaluated members":               {object(property("a", true, model.StringType)), `{ "type": "object", "allOf": [{ "properties": { "a": { "type": "string" } } }], "unevaluatedProperties": false }`},
		"unevaluated anyOf":                 {model.Intersection(open(property("a", true, model.StringType)), model.Union(open(property("b", true, model.UnknownType)), model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "anyOf": [{ "properties": { "b": true } }, { "type": "string" }], "unevaluatedProperties": false }`},
		"unevaluated if":                    {open(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "if": { "properties": { "b": true } }, "unevaluatedProperties": false }`},
		"unevaluated dependencies":          {model.Intersection(open(property("a", true, model.StringType)), model.Union(absent("b"), open(property("c", true, model.UnknownType)))), `{ "type": "object", "properties": { "a": { "type": "string" } }, "dependencies": { "b": { "properties": { "c": true } } }, "unevaluatedProperties": false }`},
		"unevaluated required dependencies": {object(property("a", true, model.NeverType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "dependencies": { "a": ["b"] }, "unevaluatedProperties": false }`},
		"unevaluated evaluates all":         {own([]model.Property{property("a", true, model.StringType)}, index(model.StringType, model.UnknownType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "allOf": [{ "additionalProperties": true }], "unevaluatedProperties": false }`},
		"unevaluated member pattern":        {model.Intersection(open(property("a", true, model.StringType)), model.Object(nil, []model.Index{index(xKey, model.StringType), index(model.StringType, model.UnknownType)})), `{ "type": "object", "properties": { "a": { "type": "string" } }, "allOf": [{ "patternProperties": { "^x-": { "type": "string" } } }], "unevaluatedProperties": false }`},
		"unevaluated in a $ref":             {model.Intersection(open(property("a", true, model.StringType)), model.Reference("D")), `{ "$defs": { "D": { "oneOf": [true] } }, "type": "object", "properties": { "a": { "type": "string" } }, "$ref": "#/$defs/D", "unevaluatedProperties": false }`},
	}, lax())
}

func TestCompositions(t *testing.T) {
	t.Parallel()

	runTypeCases(t, map[string]typeCase{
		"allOf objects":       {model.Intersection(open(property("a", false, model.StringType)), open(property("b", true, model.NumberType))), `{ "allOf": [{ "type": "object", "properties": { "a": { "type": "string" } }, "required": ["a"] }, { "type": "object", "properties": { "b": { "type": "number" } } }] }`},
		"allOf closed":        {object(property("a", true, model.StringType), property("b", true, model.NumberType)), `{ "allOf": [{ "type": "object", "properties": { "a": { "type": "string" } } }, { "type": "object", "additionalProperties": false, "properties": { "a": { "type": "string" }, "b": { "type": "number" } } }] }`},
		"allOf contradicts":   {model.NeverType, `{ "allOf": [{ "type": "string" }, { "type": "number" }] }`},
		"allOf closed member": {object(property("a", true, model.StringType)), `{ "allOf": [{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "type": "object", "properties": { "b": { "type": "number" } } }] }`},
		"allOf closed beside": {object(property("a", true, model.StringType)), `{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false, "allOf": [{ "properties": { "b": { "type": "number" } } }] }`},
		"allOf rejected key":  {model.NeverType, `{ "allOf": [{ "type": "object", "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "type": "object", "properties": { "b": { "type": "number" } }, "required": ["b"] }] }`},
		"unevaluated member":  {object(property("a", true, model.StringType), property("b", true, model.NumberType)), `{ "type": "object", "properties": { "c": {} }, "allOf": [{ "properties": { "a": { "type": "string" } }, "allOf": [{ "properties": { "b": { "type": "number" } } }], "unevaluatedProperties": false }] }`},
		"anyOf":               {model.Union(model.StringType, model.NumberType), `{ "anyOf": [{ "type": "string" }, { "type": "number" }] }`},
		"oneOf":               {model.Union(model.StringType, model.NumberType), `{ "oneOf": [{ "type": "string" }, { "type": "number" }] }`},
		"inherited type":      {model.Union(template(false, true), model.NullType), `{ "type": ["string", "null"], "allOf": [{ "pattern": "^abc" }] }`},
		"if then else":        {model.Union(model.Literal("a"), model.NumberType), `{ "if": { "type": "string" }, "then": { "const": "a" }, "else": { "type": "number" } }`},
		"if alone":            {model.UnknownType, `{ "if": { "type": "string" } }`},
		"not unknown":         {model.NeverType, `{ "type": "string", "not": {} }`},
		"not null":            {model.StringType, `{ "type": ["string", "null"], "not": { "type": "null" } }`},
		"not literals":        {model.Literal("b"), `{ "enum": ["a", "b", "c"], "not": { "enum": ["a", "c"] } }`},
		"not other":           {model.StringType, `{ "type": "string", "not": { "maxLength": 1 } }`},
		"not annotations":     {model.NeverType, `{ "not": { "description": "Anything", "$comment": "x" } }`},
		"not other types":     {model.Literal(1.0), `{ "enum": ["a", 1, null], "not": { "enum": ["a", null], "minimum": 0 } }`},
		"not true":            {model.NeverType, `{ "type": "string", "not": true }`},
		"not false":           {model.StringType, `{ "type": "string", "not": false }`},
		"not other literals":  {model.Literal(2.0), `{ "enum": [true, 1, 2], "not": { "enum": [true, 1], "maxLength": 0 } }`},
		"not oneOf":           {model.UnknownType, `{ "not": { "oneOf": [{}, {}] } }`},
		"not if":              {model.UnknownType, `{ "not": { "if": { "type": "string" }, "then": false } }`},
		"not allOf":           {model.UnknownType, `{ "not": { "allOf": [{ "not": { "type": "string" } }] } }`},
		"not type keyword":    {model.UnknownType, `{ "not": { "minimum": 0 } }`},
		"not reference":       {model.UnknownType, `{ "not": { "$ref": "#/$defs/a" }, "$defs": { "a": {} } }`},
		"not constrained":     {model.Union(model.Literal("a"), model.Literal("b")), `{ "enum": ["a", "b"], "not": { "const": "a", "pattern": "b" } }`},
		"discriminated":       {model.Union(open(property("kind", false, model.Literal("cat"))), open(property("kind", false, model.Literal("dog")))), `{ "type": "object", "discriminator": { "propertyName": "kind" }, "oneOf": [{ "properties": { "kind": { "const": "cat" } }, "required": ["kind"] }, { "properties": { "kind": { "const": "dog" } }, "required": ["kind"] }] }`},
	}, lax())
}

func TestDialects(t *testing.T) {
	t.Parallel()

	runTypeCases(t, map[string]typeCase{
		"nullable":         {model.Union(model.StringType, model.NullType), `{ "type": "string", "nullable": true }`},
		"nullable enum":    {model.Union(model.Literal("a"), model.NullType), `{ "type": "string", "nullable": true, "enum": ["a", null] }`},
		"nullable const":   {model.NullType, `{ "type": "string", "nullable": true, "const": null }`},
		"nullable member":  {model.Union(model.Literal("a"), model.NullType), `{ "type": "string", "nullable": true, "allOf": [{ "enum": ["a", null] }] }`},
		"nullable pattern": {model.Union(template(false, true), model.NullType), `{ "type": "string", "nullable": true, "allOf": [{ "pattern": "^abc" }] }`},
		"not nullable":     {model.StringType, `{ "type": "string", "nullable": false }`},
		"boolean bounds":   {model.NumberType, `{ "type": "number", "minimum": 1, "exclusiveMinimum": true, "maximum": 2 }`},
		"openapi keywords": {model.StringType, `{ "type": "string", "example": "a", "xml": {}, "externalDocs": {} }`},
	}, openAPI30())

	// An `enum` lists every value, so without null there is none
	options := openAPI30()
	options.Strict = false
	runTypeCases(t, map[string]typeCase{
		"nullable enum without null":  {model.Literal("a"), `{ "type": "string", "nullable": true, "enum": ["a"] }`},
		"nullable const without null": {model.Literal("a"), `{ "type": "string", "nullable": true, "const": "a" }`},
	}, options)

	openAPI31 := strict()
	openAPI31.Dialect = convert.OpenAPI31
	runTypeCases(t, map[string]typeCase{
		"openapi keywords": {model.StringType, `{ "type": "string", "example": "a" }`},
		"nullable ignored": {model.StringType, `{ "type": "string", "x-nullable": true }`},
	}, openAPI31)
}

// A dependent of a closed object adds no key it rejects, as `additionalProperties` reads only the `properties` and
// `patternProperties` beside it.
func TestClosedDependents(t *testing.T) {
	t.Parallel()

	absent := func(name string) *model.Type { return open(property(name, true, model.NeverType)) }
	xKey := model.Template([]model.TemplatePart{{IsString: false, Text: "x-"}, {IsString: true, Text: ""}})

	runTypeCases(t, map[string]typeCase{
		"adds no key":             {model.Intersection(object(property("foo2", true, model.UnknownType)), model.Union(absent("foo2"), open())), `{ "type": "object", "properties": { "foo2": {} }, "dependentSchemas": { "foo2": { "properties": { "bar": {} } } }, "additionalProperties": false }`},
		"requires a rejected key": {object(property("a", true, model.NeverType)), `{ "type": "object", "properties": { "a": {} }, "dependentSchemas": { "a": { "properties": { "b": {} }, "required": ["b"] } }, "additionalProperties": false }`},
		"keeps pattern keys":      {model.Intersection(own([]model.Property{property("a", true, model.StringType)}, index(xKey, model.NumberType)), model.Union(absent("a"), open(property("x-1", true, model.NumberType)))), `{ "type": "object", "properties": { "a": { "type": "string" } }, "patternProperties": { "^x-": { "type": "number" } }, "dependentSchemas": { "a": { "properties": { "x-1": { "type": "number" }, "y": {} } } }, "additionalProperties": false }`},
		"members":                 {model.Intersection(object(property("a", true, model.UnknownType), property("b", true, model.UnknownType)), model.Union(absent("a"), open(property("b", true, model.StringType))), model.Union(absent("b"), model.Intersection(open(), model.Reference("D")))), `{ "$defs": { "D": { "type": "object", "properties": { "c": {} } } }, "type": "object", "properties": { "a": {}, "b": {} }, "dependentSchemas": { "a": { "anyOf": [{ "properties": { "c": {} }, "required": ["c"] }, { "properties": { "b": { "type": "string" } } }] }, "b": { "allOf": [{ "properties": { "c": {} } }, { "$ref": "#/$defs/D" }] } }, "additionalProperties": false }`},
		"unevaluated allOf keys":  {model.Intersection(object(property("a", true, model.UnknownType), property("b", true, model.UnknownType)), model.Union(absent("a"), open(property("b", false, model.UnknownType)))), `{ "type": "object", "allOf": [{ "properties": { "b": {} } }], "properties": { "a": {} }, "dependentRequired": { "a": ["b"] }, "unevaluatedProperties": false }`},
	}, lax())
}
