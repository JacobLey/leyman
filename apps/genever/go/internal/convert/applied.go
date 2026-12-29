package convert

import (
	"maps"
	"regexp"
	"slices"

	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// This file reads what the schemas applied to the same value as another say of it: its parents, and those of its
// `$ref`, `allOf` and other compositions. Only strict mode depends on it, and the types of a keyword without a `type`.

// referenced is the schema a `$ref` refers to, if there is one. Converting the `$ref` reports one that doesn't resolve.
func (c *converter) referenced(schema *jsonv.Object, pointer string) []target {
	ref, ok := schema.Get("$ref")
	if !ok {
		return nil
	}

	found, err := c.resolve(ref, childPointer(pointer, "$ref"))
	if err != nil {
		return nil
	}

	return []target{found}
}

// listedSchemas are the schemas a keyword lists, in an array or by key, or none if it is absent, or invalid, which
// converting it reports.
func listedSchemas(schema *jsonv.Object, pointer, keyword string) []target {
	collection, _ := schema.Get(keyword)
	keywordPointer := childPointer(pointer, keyword)

	var found []target

	switch collection := collection.(type) {
	case []jsonv.Value:
		for i, member := range collection {
			found = append(found, target{schema: member, pointer: indexPointer(keywordPointer, i)})
		}
	case *jsonv.Object:
		for _, key := range collection.SortedKeys() {
			member, _ := collection.Get(key)
			found = append(found, target{schema: member, pointer: childPointer(keywordPointer, key)})
		}
	}

	return found
}

// impliedTypes are the types that the keywords of some types apply to in a schema without a `type` of its own or of a
// parent: those the nearest schema applied beside it says, by its `$ref`, or combined with it by its parents. They are
// nil if none does, or no keyword needs them.
func (c *converter) impliedTypes(schema *jsonv.Object, pointer string, parents []located) []jsonType {
	if !slices.ContainsFunc(schema.Keys(), func(keyword string) bool { return typeKeywords[keyword] != nil }) {
		return nil
	}

	for _, applied := range slices.Backward(append(slices.Clip(parents), located{value: schema, pointer: pointer})) {
		if types := c.appliedTypes(applied.value, applied.pointer, nil); types != nil {
			return types
		}
	}

	return nil
}

// appliedTypes are the types of every valid value of a schema, as the first of the schemas it applies that says: its
// `$ref`, a member of `allOf`, or all the members of `anyOf` or `oneOf`. They are nil if none does. seen holds the
// schemas this one is applied by, to stop at cycles.
func (c *converter) appliedTypes(schema *jsonv.Object, pointer string, seen map[string]bool) []jsonType {
	next := map[string]bool{pointer: true}
	maps.Copy(next, seen)

	for _, applied := range append(c.referenced(schema, pointer), listedSchemas(schema, pointer, keywordAllOf)...) {
		if types := c.typesOf(applied, next); types != nil {
			return types
		}
	}

	for _, keyword := range []string{keywordAnyOf, keywordOneOf} {
		if types := c.branchTypes(listedSchemas(schema, pointer, keyword), next); types != nil {
			return types
		}
	}

	return nil
}

// branchTypes are the types of the values of any of some schemas, or nil if one of them doesn't say.
func (c *converter) branchTypes(branches []target, seen map[string]bool) []jsonType {
	var types []jsonType

	for _, branch := range branches {
		found := c.typesOf(branch, seen)
		if found == nil {
			return nil
		}

		for _, valueType := range found {
			if !slices.Contains(types, valueType) {
				types = append(types, valueType)
			}
		}
	}

	return types
}

// typesOf are the types of a schema, by its `type` or else as appliedTypes says.
func (c *converter) typesOf(applied target, seen map[string]bool) []jsonType {
	object, ok := applied.schema.(*jsonv.Object)
	if !ok || seen[applied.pointer] {
		return nil
	}

	schema := c.inDialect(object, applied.pointer)

	// Converting that schema reports an invalid type
	types, err := readTypes(schema, applied.pointer)
	if err != nil {
		return nil
	}

	if types == nil {
		return c.appliedTypes(schema, applied.pointer, seen)
	}

	if nullable, _ := c.isNullable(schema, applied.pointer); nullable {
		types = append(types, typeNull)
	}

	return types
}

// isDeclared reports whether a schema or one of its parents declares a property, as declares says. One closed by its
// own `additionalProperties` allows no property that only its parents declare.
func (c *converter) isDeclared(schema *jsonv.Object, pointer, property string, parents []located) bool {
	seen := map[string]bool{}
	if c.declares(target{schema: schema, pointer: pointer}, property, seen) {
		return true
	}

	if additional, _ := schema.Get(keywordAdditionalProperties); isFalseSchema(additional) {
		return false
	}

	return slices.ContainsFunc(parents, func(parent located) bool {
		return c.declares(target{schema: parent.value, pointer: parent.pointer}, property, seen)
	})
}

// declares reports whether a schema says what a property is, itself or by a schema it applies to the same value: in
// `properties`, by a pattern of `patternProperties`, or by an `additionalProperties` schema. Neither the lack of
// `additionalProperties` nor true does, as they allow any property without saying so. seen holds the schemas already
// checked, to stop at cycles, and gets those this checks.
func (c *converter) declares(applied target, property string, seen map[string]bool) bool {
	object, ok := applied.schema.(*jsonv.Object)
	if !ok || seen[applied.pointer] {
		return false
	}

	seen[applied.pointer] = true
	schema := c.inDialect(object, applied.pointer)

	if declaresItself(schema, property) {
		return true
	}

	// It allows no other property, whatever the schemas beside it declare
	if additional, _ := schema.Get(keywordAdditionalProperties); isFalseSchema(additional) {
		return false
	}

	others := c.referenced(schema, applied.pointer)
	for _, keyword := range []string{
		keywordAllOf, keywordAnyOf, keywordOneOf, keywordDependentSchemas, keywordDependencies,
	} {
		others = append(others, listedSchemas(schema, applied.pointer, keyword)...)
	}

	for _, keyword := range []string{keywordThen, keywordElse} {
		branch, _ := schema.Get(keyword)
		others = append(others, target{schema: branch, pointer: childPointer(applied.pointer, keyword)})
	}

	return slices.ContainsFunc(others, func(other target) bool { return c.declares(other, property, seen) })
}

// declaresItself reports whether a schema's own object keywords say what a property is.
func declaresItself(schema *jsonv.Object, property string) bool {
	if _, ok := declaredProperties(schema).Get(property); ok {
		return true
	}

	value, _ := schema.Get("patternProperties")
	if patterns, ok := value.(*jsonv.Object); ok && slices.ContainsFunc(patterns.Keys(), func(pattern string) bool {
		// A key no dialect reads matches no property; converting `patternProperties` reports it, where it applies
		if _, err := readPattern(pattern, ""); err != nil {
			return false
		}

		return canMatchKey(keyExpression(pattern), property)
	}) {
		return true
	}

	additional, _ := schema.Get(keywordAdditionalProperties)
	others, ok := additional.(*jsonv.Object)

	return ok && others.Len() > 0
}

// keyExpression reads a key of `patternProperties`, or is nil for one only ECMAScript reads (see readPattern), so genever
// can't tell which keys it matches.
func keyExpression(pattern string) *regexp.Regexp {
	expression, err := regexp.Compile(pattern)
	if err != nil {
		return nil
	}

	return expression
}

// canMatchKey reports whether an expression of keyExpression matches a key, or may.
func canMatchKey(expression *regexp.Regexp, name string) bool {
	return expression == nil || expression.MatchString(name)
}

// coveredType is the type a schema gives a key it doesn't list in `properties`: that of every pattern matching it, or
// else additional, the type of its `additionalProperties`, or nil without one. It is unknown if nothing covers the key,
// if genever can't tell whether a pattern does, or if the object is closed, which allows no value.
func coveredType(name string, patterns []keyPattern, additional *model.Type) *model.Type {
	var types []*model.Type

	for _, pattern := range patterns {
		if pattern.expression == nil {
			return model.UnknownType
		}

		if canMatchKey(pattern.expression, name) {
			types = append(types, pattern.value)
		}
	}

	switch {
	case len(types) > 0:
		return model.Intersection(types...)
	case additional == nil || additional.Is(model.Never):
		return model.UnknownType
	default:
		return additional
	}
}
