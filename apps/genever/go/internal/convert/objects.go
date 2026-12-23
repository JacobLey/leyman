package convert

import (
	"regexp"
	"slices"

	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// propertyTypes converts each property a schema declares in `properties`.
func (c *converter) propertyTypes(schema *jsonv.Object, pointer string) (map[string]*model.Type, error) {
	value, ok := schema.Get("properties")
	if !ok {
		return map[string]*model.Type{}, nil
	}

	propertiesPointer := childPointer(pointer, "properties")

	properties, err := readObject(value, propertiesPointer)
	if err != nil {
		return nil, err
	}

	types := make(map[string]*model.Type, properties.Len())

	for _, name := range properties.SortedKeys() {
		propertySchema, _ := properties.Get(name)

		types[name], err = c.convert(propertySchema, childPointer(propertiesPointer, name), emptyScope())
		if err != nil {
			return nil, err
		}
	}

	return types, nil
}

// declaredProperties returns a schema's `properties`, already checked to be an object, or an empty object.
func declaredProperties(schema *jsonv.Object) *jsonv.Object {
	value, _ := schema.Get("properties")
	if properties, ok := value.(*jsonv.Object); ok {
		return properties
	}

	return jsonv.NewObject()
}

// objectType is the type of a schema's objects, from its properties, additional properties and dependents.
//
//nolint:cyclop,funlen // The steps of one object type, in the order they apply
func (c *converter) objectType(schema *jsonv.Object, pointer string, sub scope) (*model.Type, error) {
	requiredValue, hasRequired := schema.Get("required")

	required, err := readPropertyNames(requiredValue, hasRequired, childPointer(pointer, "required"))
	if err != nil {
		return nil, err
	}

	properties, err := c.properties(schema, pointer, required, sub)
	if err != nil {
		return nil, err
	}

	contradiction, err := objectContradiction(schema, pointer, required, sub)
	if err != nil {
		return nil, err
	}

	if contradiction != "" {
		return c.contradiction(contradiction, pointer)
	}

	patterns, err := c.patternProperties(schema, pointer)
	if err != nil {
		return nil, err
	}

	nameKeys, err := c.propertyNameKeys(schema, pointer)
	if err != nil {
		return nil, err
	}

	additional, hasAdditional := schema.Get(keywordAdditionalProperties)

	var additionalType *model.Type
	if hasAdditional {
		additionalType, err = c.convert(additional, childPointer(pointer, keywordAdditionalProperties), emptyScope())
		if err != nil {
			return nil, err
		}
	}

	// The properties only required here have no pointer. As the schema doesn't list them in `properties`, its other
	// keywords apply to them
	for i, property := range properties {
		if property.Pointer == "" {
			properties[i].Type = model.Intersection(property.Type, coveredType(property.Name, patterns, additionalType))
		}
	}

	// A pattern of every key leaves none for `additionalProperties`, so its type is in place of theirs
	if everyKey := everyKeyType(patterns); everyKey != nil {
		additionalType, hasAdditional = everyKey, true
	}

	index, properties := patternKeys(patterns, properties)

	unevaluated, _ := schema.Get(keywordUnevaluatedProperties)
	// An `additionalProperties` no value is valid for closes the object: `false`, or any schema converted to never,
	// such as `{ "not": {} }` or `{ "not": true }`. `unevaluatedProperties: false` (or `{ "not": {} }`, the same)
	// closes it as well, where the keys other keywords evaluate are known statically: the other parts of the
	// intersection keep the properties they declare. Its schema is otherwise never read, so only isFalseSchema decides
	closed := (hasAdditional && additionalType.Is(model.Never)) ||
		(!hasAdditional && isFalseSchema(unevaluated) && c.closesUnevaluated(schema, pointer))

	if closed {
		if contradiction := closedContradiction(schema, pointer); contradiction != "" {
			return c.contradiction(contradiction, pointer)
		}
	}

	if closed {
		// A key of a pattern no value is valid for is rejected as any other key of a closed object is, where an index
		// signature of never would leave the object open
		index = slices.DeleteFunc(index, func(signature model.Index) bool { return signature.Value.Is(model.Never) })
	}

	switch {
	case hasAdditional && !closed:
		index, properties = additionalKeys(additionalType, nameKeys, index, properties)
	case !closed && (len(properties) > 0 || len(index) > 0):
		// Keys no property declares are kept, as JSON Schema allows them unless additionalProperties is false. An
		// object with no properties or patterns stays the plain object type, which keeps every key already
		index, properties = additionalKeys(model.UnknownType, nameKeys, index, properties)
	}

	// `additionalProperties` reads only `properties` and `patternProperties` of the same schema
	// (https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.2.3), so a closed object rejects a key only
	// a dependent declares, as it does any other. `unevaluatedProperties` allows the keys of `allOf` members and a
	// `$ref` too, which its properties don't name
	var isAllowed func(string) bool
	if closed && isOwnKeys(schema) {
		isAllowed = allowedKeys(properties, index)
	}

	dependents, err := c.dependents(schema, pointer, sub, isAllowed)
	if err != nil {
		return nil, err
	}

	closure := objectClosure(schema, hasAdditional, closed)
	if len(properties) > 0 || len(index) > 0 {
		return model.Intersection(
			append([]*model.Type{model.Closed(properties, index, closure)}, dependents...)...,
		), nil
	}

	return model.Intersection(append([]*model.Type{keylessObject(closure, nameKeys, dependents)}, dependents...)...), nil
}

// objectClosure is how an object schema's object limits the keys of an intersection it is in. With
// `additionalProperties`, its properties and index signatures name every key it allows. Closed by
// `unevaluatedProperties`, it also allows the keys of the other parts, unless it has none (see isOwnKeys).
func objectClosure(schema *jsonv.Object, hasAdditional, closed bool) model.Closure {
	switch {
	case hasAdditional || (closed && isOwnKeys(schema)):
		return model.ClosureOwn
	case closed:
		return model.ClosureEvaluated
	default:
		return model.ClosureNone
	}
}

// keylessObject is the object of a schema without properties or index signatures: closed, or any object.
// `propertyNames: false` allows no keys, as `additionalProperties: false` does without properties. With dependents,
// which only name some keys, the object keeps every other key, as the object type would be dropped beside them.
func keylessObject(closure model.Closure, nameKeys, dependents []*model.Type) *model.Type {
	switch {
	case closure != model.ClosureNone:
		return model.Closed(nil, nil, closure)
	case len(nameKeys) == 0:
		return model.Closed(nil, nil, model.ClosureOwn)
	case len(dependents) > 0:
		return model.Object(nil, []model.Index{{Key: model.StringType, Value: model.UnknownType}})
	default:
		return model.ObjectType
	}
}

// closesUnevaluated reports whether `unevaluatedProperties: false` (or `{ "not": {} }`) closes a schema's objects as
// `additionalProperties: false` does, because the keys it evaluates are known statically: those of the `properties` and
// `patternProperties` of the schema, its `allOf` members and the schemas its `$ref`s refer to, at any depth. A keyword
// that evaluates keys only for some values (`anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`)
// leaves it open, as does an `additionalProperties` or `unevaluatedProperties` among them other than false (see
// isFalseSchema), which evaluates every key, and the `patternProperties` of a member: the struct would have no field
// for the keys a member's pattern evaluates, as it has no pattern of its own.
func (c *converter) closesUnevaluated(schema *jsonv.Object, pointer string) bool {
	return c.evaluatesStatically(schema, pointer, true, map[string]bool{})
}

// evaluatesStatically reports whether the keys a schema evaluates are known statically, as closesUnevaluated says.
func (c *converter) evaluatesStatically(value jsonv.Value, pointer string, isRoot bool, visited map[string]bool) bool {
	schema, isObject := value.(*jsonv.Object)
	if !isObject || visited[pointer] {
		return true
	}

	visited[pointer] = true

	if evaluatesSome(schema) || (!isRoot && evaluatesOthers(schema)) {
		return false
	}

	allOf, _ := schema.Get(keywordAllOf)
	members, _ := allOf.([]jsonv.Value)

	for position, member := range members {
		if !c.evaluatesStatically(member, indexPointer(childPointer(pointer, keywordAllOf), position), false, visited) {
			return false
		}
	}

	ref, ok := schema.Get("$ref")
	if !ok {
		return true
	}

	// An invalid reference is reported when the reference itself is converted
	referenced, err := c.resolve(ref, childPointer(pointer, "$ref"))
	if err != nil {
		return false
	}

	return c.evaluatesStatically(referenced.schema, referenced.pointer, false, visited)
}

// evaluatesSome reports whether a schema has a keyword that evaluates keys only for some values: `anyOf`, `oneOf`, `if`,
// `dependentSchemas`, or a schema in `dependencies`.
func evaluatesSome(schema *jsonv.Object) bool {
	for _, keyword := range []string{keywordAnyOf, keywordOneOf, "if", keywordDependentSchemas} {
		if _, ok := schema.Get(keyword); ok {
			return true
		}
	}

	value, _ := schema.Get(keywordDependencies)
	dependencies, isMap := value.(*jsonv.Object)

	return isMap && slices.ContainsFunc(dependencies.Keys(), func(key string) bool {
		dependent, _ := dependencies.Get(key)

		return !isArray(dependent)
	})
}

// evaluatesOthers reports whether a member schema evaluates keys beyond its `properties`: every key, by an
// `additionalProperties` or `unevaluatedProperties` other than false, or those its `patternProperties` match. An
// `additionalProperties` or `unevaluatedProperties` no value is valid for evaluates no key of a valid value, as that key
// would make it invalid.
func evaluatesOthers(schema *jsonv.Object) bool {
	if _, ok := schema.Get("patternProperties"); ok {
		return true
	}

	for _, keyword := range []string{keywordAdditionalProperties, keywordUnevaluatedProperties} {
		if other, ok := schema.Get(keyword); ok && !isFalseSchema(other) {
			return true
		}
	}

	return false
}

// properties lists an object's properties: those it declares, then those it requires that a parent declares.
func (c *converter) properties(
	schema *jsonv.Object, pointer string, required []string, sub scope,
) ([]model.Property, error) {
	propertySchemas := declaredProperties(schema)
	properties := make([]model.Property, 0, propertySchemas.Len())

	for _, name := range propertySchemas.Keys() {
		propertySchema, _ := propertySchemas.Get(name)
		properties = append(properties, model.Property{
			Doc:      readDoc(propertySchema),
			Name:     name,
			Optional: !slices.Contains(required, name),
			Pointer:  childPointer(childPointer(pointer, "properties"), name),
			Type:     sub.properties[name],
		})
	}

	for _, name := range required {
		if _, ok := propertySchemas.Get(name); ok {
			continue
		}

		// Declared by a parent schema, e.g. `required` in an `allOf` member
		propertyType, ok := sub.properties[name]
		if !ok {
			propertyType = model.UnknownType
		}

		if !ok && !c.isDeclared(schema, pointer, name, sub.schemas) {
			message := "Required property " + quote(name) + ` is not in "properties"`
			if err := c.strictError(message, childPointer(pointer, "required")); err != nil {
				return nil, err
			}
		}

		properties = append(properties, model.Property{
			Doc: nil, Name: name, Optional: false, Pointer: "", Type: propertyType,
		})
	}

	return properties, nil
}

// objectContradiction says why an object schema accepts no objects, or is empty if it does.
func objectContradiction(schema *jsonv.Object, pointer string, required []string, sub scope) (string, error) {
	minProperties, err := readCount(schema, "minProperties", pointer)
	if err != nil {
		return "", err
	}

	maxProperties, err := readCount(schema, "maxProperties", pointer)
	if err != nil {
		return "", err
	}

	minProperties = max(minProperties, 0)
	unique := map[string]bool{}

	for _, name := range required {
		unique[name] = true
	}

	if maxProperties >= 0 && max(minProperties, float64(len(unique))) > maxProperties {
		return `"minProperties" or "required" need more properties than "maxProperties" allows`, nil
	}

	if name, isNever := neverRequired(required, sub); isNever {
		return "Required property " + quote(name) + " is never valid", nil
	}

	return "", nil
}

// isOwnKeys reports whether a closed object schema allows only the keys of its own `properties` and
// `patternProperties`: when `additionalProperties` closes it, or `unevaluatedProperties` does without `allOf` members or
// a `$ref`, whose keys it allows too.
func isOwnKeys(schema *jsonv.Object) bool {
	_, hasAdditional := schema.Get(keywordAdditionalProperties)
	_, hasAllOf := schema.Get(keywordAllOf)
	_, hasRef := schema.Get("$ref")

	return hasAdditional || (!hasAllOf && !hasRef)
}

// allowedKeys reports whether a closed object of properties and index allows a key.
func allowedKeys(properties []model.Property, index []model.Index) func(string) bool {
	return func(name string) bool {
		return slices.ContainsFunc(properties, func(property model.Property) bool { return property.Name == name }) ||
			slices.ContainsFunc(index, func(signature model.Index) bool { return model.CanMatchPattern(signature.Key, name) })
	}
}

// onlyKeys leaves out of a type's objects the properties a closed object beside it doesn't allow, as in a valid value
// its key can never be present: an optional one is dropped, and a required one makes its object never. A `$ref` keeps
// its named type as it is, as other types use it too.
func onlyKeys(value *model.Type, isAllowed func(string) bool) *model.Type {
	if value.Kind == model.KindObject {
		properties := slices.DeleteFunc(slices.Clone(value.Properties), func(property model.Property) bool {
			return !isAllowed(property.Name)
		})
		if len(properties) == len(value.Properties) {
			return value
		}

		if slices.ContainsFunc(value.Properties, func(property model.Property) bool {
			return !property.Optional && !isAllowed(property.Name)
		}) {
			return model.NeverType
		}

		return model.Object(properties, value.Index)
	}

	if value.Kind != model.KindUnion && value.Kind != model.KindIntersection {
		return value
	}

	members := make([]*model.Type, len(value.Members))
	for position, member := range value.Members {
		members[position] = onlyKeys(member, isAllowed)
	}

	if value.Kind == model.KindUnion {
		return model.Union(members...)
	}

	return model.Intersection(members...)
}

// closedContradiction says why a closed object schema accepts no objects, or is empty if it does: it allows only its
// own keys (see isOwnKeys), and `minProperties` needs more than its properties.
func closedContradiction(schema *jsonv.Object, pointer string) string {
	// Already read by objectContradiction, which fails on an invalid count
	minProperties, _ := readCount(schema, "minProperties", pointer)
	_, hasPatterns := schema.Get("patternProperties")

	if isOwnKeys(schema) && !hasPatterns && minProperties > float64(declaredProperties(schema).Len()) {
		return `"minProperties" is more than the properties allowed`
	}

	return ""
}

// neverRequired returns the first required property that is never valid, if any.
func neverRequired(required []string, sub scope) (string, bool) {
	for _, name := range required {
		if propertyType, ok := sub.properties[name]; ok && propertyType.Is(model.Never) {
			return name, true
		}
	}

	return "", false
}

// additionalKeys adds the keys no property declares to an object, with the type value: as index signatures for the
// keys `propertyNames` allows, and optional properties for its literal keys.
func additionalKeys(
	value *model.Type, nameKeys []*model.Type, index []model.Index, properties []model.Property,
) ([]model.Index, []model.Property) {
	patterns := slices.Clone(index)

	for _, key := range nameKeys {
		if key.Kind != model.KindLiteral {
			// The index holds only the keys no property or pattern declares, so its value is the additionalProperties
			// type alone
			index = append(index, model.Index{Key: key, Value: value})

			continue
		}

		name, _ := key.Literal.(string)
		if !slices.ContainsFunc(properties, func(property model.Property) bool { return property.Name == name }) {
			// A literal key can't be an index signature, so it is an optional property
			properties = append(properties, model.Property{
				Doc: nil, Name: name, Optional: true, Pointer: "", Type: literalKeyType(value, patterns, name),
			})
		}
	}

	return index, properties
}

// literalKeyType is the type of a literal key of `propertyNames` that no property declares: value, of
// `additionalProperties`, or of a pattern that matches it, which applies instead.
func literalKeyType(value *model.Type, patterns []model.Index, name string) *model.Type {
	types := []*model.Type{value}

	for _, pattern := range patterns {
		if model.CanMatchPattern(pattern.Key, name) {
			types = append(types, pattern.Value)
		}
	}

	return model.Union(types...)
}

// propertyNameKeys are the keys `propertyNames` allows, as the keys of `additionalProperties`: string, templates, or
// string literals.
func (c *converter) propertyNameKeys(schema *jsonv.Object, pointer string) ([]*model.Type, error) {
	value, ok := schema.Get("propertyNames")
	if !ok {
		return []*model.Type{model.StringType}, nil
	}

	names, err := c.convert(value, childPointer(pointer, "propertyNames"), scope{
		properties: map[string]*model.Type{}, types: []jsonType{typeString}, unguarded: nil, schemas: nil,
	})
	if err != nil {
		return nil, err
	}

	members := []*model.Type{names}
	if names.Kind == model.KindUnion {
		members = names.Members
	}

	var keys []*model.Type

	for _, member := range members {
		if key := nameKey(member); key != nil {
			keys = append(keys, key)
		}
	}

	return keys, nil
}

// nameKey is the key of a member of the `propertyNames` type, or nil if no string is one.
func nameKey(member *model.Type) *model.Type {
	_, isString := member.Literal.(string)

	switch {
	case member.Kind == model.KindTemplate || (member.Kind == model.KindLiteral && isString):
		return member
	// Any other string type (e.g. an intersection of patterns) is as wide as string
	case member.Kind == model.KindIntersection || member.Is(model.String) || member.Is(model.Unknown):
		return model.StringType
	default:
		return nil
	}
}

// A keyPattern is a key of `patternProperties`, with the type of the values of the keys it matches.
type keyPattern struct {
	// expression is as keyExpression reads it.
	expression *regexp.Regexp
	key        *model.Type
	value      *model.Type
	pointer    string
	// isEveryKey is whether it is a pattern every key matches, such as `.*`.
	isEveryKey bool
}

// patternProperties converts `patternProperties`, in the schema's order.
func (c *converter) patternProperties(schema *jsonv.Object, pointer string) ([]keyPattern, error) {
	value, ok := schema.Get("patternProperties")
	if !ok {
		return nil, nil
	}

	patternPointer := childPointer(pointer, "patternProperties")

	schemas, err := readObject(value, patternPointer)
	if err != nil {
		return nil, err
	}

	// Visited in the order of SortedKeys, and added in the schema's order
	converted := make(map[string]keyPattern, schemas.Len())

	for _, pattern := range schemas.SortedKeys() {
		keyPointer := childPointer(patternPointer, pattern)

		if _, err := readPattern(pattern, keyPointer); err != nil {
			return nil, err
		}

		patternSchema, _ := schemas.Get(pattern)

		value, err := c.convert(patternSchema, keyPointer, emptyScope())
		if err != nil {
			return nil, err
		}

		converted[pattern] = keyPattern{
			expression: keyExpression(pattern), key: patternType(pattern), value: value, pointer: keyPointer,
			isEveryKey: anyString.MatchString(pattern),
		}
	}

	patterns := make([]keyPattern, 0, schemas.Len())
	for _, pattern := range schemas.Keys() {
		patterns = append(patterns, converted[pattern])
	}

	return patterns, nil
}

// everyKeyType is the type of every key, by the patterns all of them match, or nil without one.
func everyKeyType(patterns []keyPattern) *model.Type {
	var types []*model.Type

	for _, pattern := range patterns {
		if pattern.isEveryKey {
			types = append(types, pattern.value)
		}
	}

	if types == nil {
		return nil
	}

	return model.Intersection(types...)
}

// patternKeys are the index signatures of patterns, or none beside a pattern of every key, whose type (see
// everyKeyType) the keys of the others have too. One matching exactly one key is an optional property instead, added
// to properties.
func patternKeys(patterns []keyPattern, properties []model.Property) ([]model.Index, []model.Property) {
	var index []model.Index

	hasEveryKey := slices.ContainsFunc(patterns, func(pattern keyPattern) bool { return pattern.isEveryKey })

	for _, pattern := range patterns {
		if pattern.key.Kind == model.KindLiteral {
			name, _ := pattern.key.Literal.(string)
			properties = append(properties, model.Property{
				Doc: nil, Name: name, Optional: true, Pointer: pattern.pointer, Type: pattern.value,
			})
		} else if !hasEveryKey {
			index = append(index, model.Index{Key: pattern.key, Value: pattern.value})
		}
	}

	return index, properties
}

// anyKeys is the index of an object that allows any other key, of any value.
//
//nolint:gochecknoglobals // Never changed
var anyKeys = []model.Index{{Key: model.StringType, Value: model.UnknownType}}

// dependents are the types of `dependentRequired` and `dependentSchemas` (or the older `dependencies`), to intersect
// with the object: when a property is present, other properties are required, or another schema applies. With
// isAllowed, of an object closed to its own keys, each leaves out the keys the object rejects (see onlyKeys), so one
// that requires such a key makes its property never present, which strict mode reports, as the property looks
// allowed.
func (c *converter) dependents(
	schema *jsonv.Object, pointer string, sub scope, isAllowed func(string) bool,
) ([]*model.Type, error) {
	var dependents []*model.Type

	objectScope := sub
	objectScope.types = []jsonType{typeObject}

	for _, keyword := range []string{keywordDependentRequired, keywordDependentSchemas, keywordDependencies} {
		value, ok := schema.Get(keyword)
		if !ok {
			continue
		}

		keywordPointer := childPointer(pointer, keyword)

		entries, err := readObject(value, keywordPointer)
		if err != nil {
			return nil, err
		}

		// Visited in the order of SortedKeys, and added in the schema's order
		presents := make(map[string]*model.Type, entries.Len())

		for _, name := range entries.SortedKeys() {
			dependent, _ := entries.Get(name)
			dependentPointer := childPointer(keywordPointer, name)

			presents[name], err = c.dependent(keyword, dependent, dependentPointer, sub, objectScope)
			if err == nil && isAllowed != nil {
				presents[name], err = c.allowedDependent(name, dependent, presents[name], dependentPointer, isAllowed)
			}

			if err != nil {
				return nil, err
			}
		}

		for _, name := range entries.Keys() {
			// Only the property is absent, and other keys are as the object allows
			absent := model.Object([]model.Property{{
				Doc: nil, Name: name, Optional: true, Pointer: "", Type: model.NeverType,
			}}, anyKeys)
			if isAllowed != nil {
				absent = onlyKeys(absent, isAllowed)
			}

			dependents = append(dependents, model.Union(absent, presents[name]))
		}
	}

	return dependents, nil
}

// allowedDependent leaves out of the type of a property's dependent the keys a closed object doesn't allow, and fails
// in strict mode if that leaves no value while the object allows the property.
func (c *converter) allowedDependent(
	name string, dependent jsonv.Value, present *model.Type, pointer string, isAllowed func(string) bool,
) (*model.Type, error) {
	allowed := onlyKeys(present, isAllowed)
	if !isAllowed(name) || !allowed.Is(model.Never) || present.Is(model.Never) {
		return allowed, nil
	}

	message := "Property " + quote(name) + " is never valid, as its dependent schema requires a key the object " +
		"doesn't allow"

	// A list of required properties, already read by dependent. A schema is never an array
	if required, err := readPropertyNames(dependent, true, pointer); err == nil {
		rejected := required[slices.IndexFunc(required, func(required string) bool { return !isAllowed(required) })]
		message = "Property " + quote(name) + " is never valid, as it requires " + quote(rejected) +
			", which the object doesn't allow"
	}

	return allowed, c.strictError(message, pointer)
}

// dependent is the type of an object with a property that has a dependent: the schema that then applies, or the
// properties that are then required.
func (c *converter) dependent(
	keyword string, dependent jsonv.Value, pointer string, sub, objectScope scope,
) (*model.Type, error) {
	if keyword == keywordDependentSchemas || (keyword == keywordDependencies && !isArray(dependent)) {
		return c.convert(dependent, pointer, objectScope)
	}

	names, err := readPropertyNames(dependent, true, pointer)
	if err != nil {
		return nil, err
	}

	properties := make([]model.Property, len(names))

	for position, name := range names {
		propertyType, ok := sub.properties[name]
		if !ok {
			propertyType = model.UnknownType
		}

		properties[position] = model.Property{Doc: nil, Name: name, Optional: false, Pointer: "", Type: propertyType}
	}

	// Only the properties are required, and other keys are as the object allows
	return model.Object(properties, anyKeys), nil
}
