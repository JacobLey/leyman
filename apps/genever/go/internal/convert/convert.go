package convert

import (
	"cmp"
	"maps"
	"slices"
	"strings"

	"github.com/JacobLey/leyman/apps/genever/go/internal/gerr"
	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// A scope is the context a subschema inherits from the schema it is applied with, e.g. the members of `allOf`.
type scope struct {
	// properties are the types of the properties declared by this schema and its parents, for keywords that name a
	// property without declaring it, e.g. `required` in a `then`.
	properties map[string]*model.Type
	// types are the types of the parent schema, or nil for any. Type specific keywords without a `type` of their own
	// apply to these.
	types []jsonType
	// unguarded are the canonical JSON Pointers of the referenced schemas this one is part of, without a property or
	// item in between, so it applies to the same value: the named type being converted, and any schema inlined into
	// it. A `$ref` back to one of them never matches anything a terminating validator could accept.
	unguarded []string
	// schemas are this schema and its parents, which apply to the same value, without the keywords their dialects
	// ignore (see inDialect).
	schemas []located
}

// emptyScope is the scope of a schema applied to a property or item, which inherits nothing.
func emptyScope() scope {
	return scope{properties: map[string]*model.Type{}, types: nil, unguarded: nil, schemas: nil}
}

// pendingType is a schema to generate as a named type.
type pendingType struct {
	schema  jsonv.Value
	name    string
	pointer string
}

// A converter converts one document.
type converter struct {
	root    jsonv.Value
	names   *typeNames
	named   map[string]string
	pending []pendingType
	// sameValueCache holds the result of sameValueReferences, by the referenced schema's pointer.
	sameValueCache map[string]map[string]bool
	// inlined holds the types of the schemas reference inlined, by their pointer and those of the schemas they are
	// part of.
	inlined map[string]*model.Type
	index   documentIndex
	options Options
}

// Convert converts a JSON Schema document. The root schema, every definition (`$defs`/`definitions`) at the root of
// the document, and any other schema targeted by a `$ref`, becomes a named type, and everything else is inlined. It
// returns the root (named rootName) first, then the rest sorted by name, by byte. The error is a *gerr.Error.
func Convert(root jsonv.Value, rootName string, options Options) ([]NamedType, error) {
	index, err := indexFiles(root, []target{{schema: root, pointer: "#"}}, options.Files, options.BaseURI, false)
	if err != nil {
		return nil, err
	}

	conv := &converter{
		root:           root,
		names:          newTypeNames(),
		named:          map[string]string{},
		pending:        nil,
		sameValueCache: map[string]map[string]bool{},
		inlined:        map[string]*model.Type{},
		index:          index,
		options:        options,
	}
	conv.register("#", rootName, root)

	for _, container := range []string{keywordDefs, "definitions"} {
		if err := conv.registerContainer(container); err != nil {
			return nil, err
		}
	}

	types, err := conv.convertPending()
	if err != nil {
		return nil, err
	}

	slices.SortFunc(types[1:], func(a, b NamedType) int {
		return cmp.Compare(a.Name, b.Name)
	})

	return types, nil
}

// Document converts an OpenAPI document. Each of its `components.schemas`, and any other schema targeted by a
// `$ref`, becomes a named type, sorted by name, by byte. Then each operation with an `operationId` has a type for what
// a call to it sends, and one for each JSON response body, in the order of `paths`. The error is a *gerr.Error.
func Document(document jsonv.Value, options Options) ([]NamedType, error) {
	conv := &converter{
		root:           document,
		names:          newTypeNames(),
		named:          map[string]string{},
		pending:        nil,
		sameValueCache: map[string]map[string]bool{},
		inlined:        map[string]*model.Type{},
		index:          documentIndex{}, //nolint:exhaustruct_v5 // Set once the components are found valid
		options:        options,
	}

	components, err := conv.child(document, "#", "components")
	if err != nil {
		return nil, err
	}

	if components != nil {
		if err := conv.registerSchemas(components, "#/components", "schemas"); err != nil {
			return nil, err
		}
	}

	// A document is not a schema, but each of its components is
	conv.index, err = indexFiles(document, documentParts(document, true).schemas, options.Files, options.BaseURI, false)
	if err != nil {
		return nil, err
	}

	// Operations before the pending schemas, in the order the TypeScript genever converts them
	operations, err := conv.operations(document)
	if err != nil {
		return nil, err
	}

	types, err := conv.convertPending()
	if err != nil {
		return nil, err
	}

	slices.SortFunc(types, func(a, b NamedType) int {
		return cmp.Compare(a.Name, b.Name)
	})

	return append(types, operationTypes(conv.names, operations, options.ParameterDefaults)...), nil
}

// dialectOf is the dialect of the schema at a JSON Pointer: the document's, or that of the file it is in.
func (c *converter) dialectOf(pointer string) Dialect {
	if strings.HasPrefix(pointer, "#") {
		return c.options.Dialect
	}

	uri, _, _ := strings.Cut(pointer, "#")

	return c.options.Files[uri].dialect
}

// child reads a key of an object that, if present, must be an object, and returns it, or nil if absent.
func (c *converter) child(parent jsonv.Value, pointer, key string) (*jsonv.Object, error) {
	value, isPresent := parent.(*jsonv.Object).Get(key) //nolint:forcetypeassert // Only called on objects
	if !isPresent {
		return nil, nil //nolint:nilnil // Absent
	}

	return readObject(value, childPointer(pointer, key))
}

// convertPending converts every named schema, including those found while converting.
func (c *converter) convertPending() ([]NamedType, error) {
	var types []NamedType

	// Converting may register more schemas, so the loop runs until none is left
	for len(types) < len(c.pending) {
		pending := c.pending[len(types)]
		named := scope{properties: map[string]*model.Type{}, types: nil, unguarded: []string{pending.pointer}, schemas: nil}

		converted, err := c.convert(pending.schema, pending.pointer, named)
		if err != nil {
			return nil, err
		}

		types = append(types, NamedType{
			Doc: readDoc(pending.schema), Name: pending.name, Pointer: pending.pointer, Type: converted,
			Result: nil,
		})
	}

	return types, nil
}

// groupKeywords are the keywords of a schema that only groups definitions, such as a bundled file of shared `$defs`.
//
//nolint:gochecknoglobals // Never changed
var groupKeywords = setOf("$comment", "$defs", "$id", "$schema", "definitions", "description", "title")

// isDefinitionGroup reports whether a schema only groups other definitions, and so is not a type of its own. Its
// definitions are still types when referenced, and it is too if referenced itself.
func isDefinitionGroup(value jsonv.Value) bool {
	schema, ok := value.(*jsonv.Object)
	if !ok {
		return false
	}

	_, hasDefs := schema.Get("$defs")
	_, hasDefinitions := schema.Get("definitions")

	return (hasDefs || hasDefinitions) && !slices.ContainsFunc(schema.Keys(), func(keyword string) bool {
		return !groupKeywords[keyword]
	})
}

// loadedAlias returns the `$ref` of a schema Load embedded as an alias (Options.Aliases), which references see through.
// Load writes each as `{ $id, $ref }`, with an absolute URI.
func (c *converter) loadedAlias(found target) (string, bool) {
	if !c.options.Aliases[found.pointer] {
		return "", false
	}

	ref, _ := found.schema.(*jsonv.Object).Get("$ref") //nolint:forcetypeassert // Load writes each alias as an object

	return ref.(string), true //nolint:forcetypeassert // Load writes each alias's `$ref` as a string
}

// registerContainer names every schema of a container at the root of the document, such as `$defs`, so each is
// generated even if it is not referenced.
func (c *converter) registerContainer(key string) error {
	root, isObject := c.root.(*jsonv.Object)
	if !isObject {
		return nil
	}

	return c.registerSchemas(root, "#", key)
}

// registerSchemas names every schema of a container, a key of parent, if present.
func (c *converter) registerSchemas(parent *jsonv.Object, parentPointer, key string) error {
	container, err := c.child(parent, parentPointer, key)
	if err != nil || container == nil {
		return err
	}

	pointer := childPointer(parentPointer, key)

	for _, name := range container.SortedKeys() {
		schema, _ := container.Get(name)
		if schemaPointer := childPointer(pointer, name); !isDefinitionGroup(schema) && !c.options.Aliases[schemaPointer] {
			c.register(schemaPointer, name, schema)
		}
	}

	return nil
}

// register names a schema, not yet named, to generate as a named type, and returns its name.
func (c *converter) register(pointer, name string, schema jsonv.Value) string {
	reserved := c.names.reserve(name)
	c.named[pointer] = reserved
	c.pending = append(c.pending, pendingType{name: reserved, pointer: pointer, schema: schema})

	return reserved
}

// strictError returns a strict mode error, or nil outside strict mode.
func (c *converter) strictError(message, pointer string) error {
	if c.options.Strict {
		return gerr.Strict(message, pointer)
	}

	return nil
}

// contradiction is the type of a schema no value can match, because it contradicts itself. It fails in strict mode.
func (c *converter) contradiction(message, pointer string) (*model.Type, error) {
	if err := c.strictError(message+", so no value is valid", pointer); err != nil {
		return nil, err
	}

	return model.NeverType, nil
}

// referenceName is the name of the type of a referenced schema: a definition (in any `$defs` or `definitions`) is
// named after its key, and anything else after its whole path. The root of an OpenAPI document (`#`), which isn't
// named as a JSON Schema's root is, has an empty path.
func referenceName(pointer string) string {
	parent := pointer[:max(strings.LastIndex(pointer, "/"), 0)]
	isDefinition := strings.HasSuffix(parent, "/$defs") || strings.HasSuffix(parent, "/definitions") ||
		strings.HasSuffix(parent, "#/components/schemas")

	start := min(strings.Index(pointer, "#")+len("#/"), len(pointer))
	if isDefinition {
		start = len(parent) + 1
	}

	segments := strings.Split(pointer[start:], "/")
	for i, segment := range segments {
		segments[i] = decodeSegment(segment)
	}

	return strings.Join(segments, " ")
}

// convert converts a schema at a JSON Pointer, in a scope.
func (c *converter) convert(value jsonv.Value, pointer string, inherited scope) (*model.Type, error) {
	switch value {
	case true:
		return model.UnknownType, nil
	case false:
		return model.NeverType, nil
	}

	schema, err := readObject(value, pointer)
	if err != nil {
		return nil, err
	}

	known := c.inDialect(schema, pointer)

	types, err := c.types(schema, known, pointer, inherited)
	if err != nil {
		return nil, err
	}

	schema = known

	nullable, err := c.isNullable(schema, pointer)
	if err != nil {
		return nil, err
	}

	sub, err := c.subScope(schema, pointer, types, nullable, inherited)
	if err != nil {
		return nil, err
	}

	converted, err := c.combine(schema, pointer, types, sub, inherited)
	if err != nil {
		return nil, err
	}

	converted, err = c.not(schema, pointer, converted, sub)
	if err != nil || !nullable {
		return converted, err
	}

	return c.nullable(schema, pointer, converted)
}

// subScope is the scope of a schema's subschemas of the same value, which its `enum` and `const` are checked in too. Of
// a nullable schema, its types include null.
func (c *converter) subScope(
	schema *jsonv.Object, pointer string, types []jsonType, nullable bool, inherited scope,
) (scope, error) {
	if types != nil && nullable {
		types = append(slices.Clip(types), typeNull)
	}

	if err := c.checkValues(schema, pointer, types); err != nil {
		return scope{}, err
	}

	if discriminator, ok := schema.Get("discriminator"); ok {
		if err := c.checkDiscriminator(schema, discriminator, pointer); err != nil {
			return scope{}, err
		}
	}

	own, err := c.propertyTypes(schema, pointer)
	if err != nil {
		return scope{}, err
	}

	properties := make(map[string]*model.Type, len(inherited.properties)+len(own))
	maps.Copy(properties, inherited.properties)
	maps.Copy(properties, own)

	return scope{
		properties: properties,
		types:      types,
		unguarded:  inherited.unguarded,
		schemas:    append(slices.Clip(inherited.schemas), located{value: schema, pointer: pointer}),
	}, nil
}

// combine intersects the parts of a schema's type: its own type keywords, values, compositions and reference.
func (c *converter) combine(
	schema *jsonv.Object, pointer string, types []jsonType, sub, inherited scope,
) (*model.Type, error) {
	// Without type specific keywords, a subschema adds nothing to the types it inherits
	_, hasType := schema.Get("type")
	isTyped := hasType || slices.ContainsFunc(schema.Keys(), func(keyword string) bool {
		_, ok := typeKeywords[keyword]

		return ok
	})

	parts := []*model.Type{model.UnknownType}

	if isTyped && types != nil {
		members := make([]*model.Type, len(types))

		for position, valueType := range types {
			typed, err := c.typed(schema, pointer, valueType, sub)
			if err != nil {
				return nil, err
			}

			members[position] = typed
		}

		parts[0] = model.Union(members...)
	}

	values, err := valueTypes(schema, pointer)
	if err != nil {
		return nil, err
	}

	compositions, err := c.compositions(schema, pointer, sub)
	if err != nil {
		return nil, err
	}

	parts = append(parts, values...)
	parts = append(parts, compositions...)

	if ref, ok := schema.Get("$ref"); ok {
		referenced, err := c.reference(ref, childPointer(pointer, "$ref"), inherited)
		if err != nil {
			return nil, err
		}

		parts = append(parts, referenced)
	}

	return c.intersect(schema, pointer, parts)
}

// intersect intersects the parts of a schema's type. A part closed to its own keys rejects a key another part requires,
// which strict mode reports, as no value is valid. Closed by `unevaluatedProperties` to the keys of its parts, the
// schema's object is closed to its own keys once they are merged into it.
func (c *converter) intersect(schema *jsonv.Object, pointer string, parts []*model.Type) (*model.Type, error) {
	if name, rejected := model.RejectedRequired(parts); rejected {
		return c.contradiction("Required property "+quote(name)+
			" is never valid, as another part of the schema doesn't allow it", pointer)
	}

	converted := model.Intersection(parts...)

	// Without `additionalProperties`, and with `allOf` members or a `$ref`, whose keys it allows
	if isOwnKeys(schema) {
		return converted, nil
	}

	if unevaluated, ok := schema.Get(keywordUnevaluatedProperties); ok && isFalseSchema(unevaluated) &&
		c.closesUnevaluated(schema, pointer) {
		return model.CloseEvaluated(converted), nil
	}

	return converted, nil
}

// valueTypes are the types of `enum` and `const`.
func valueTypes(schema *jsonv.Object, pointer string) ([]*model.Type, error) {
	var values []*model.Type

	if enum, ok := schema.Get("enum"); ok {
		array, isArray := enum.([]jsonv.Value)
		if !isArray {
			return nil, gerr.Invalid("enum must be an array", childPointer(pointer, "enum"))
		}

		literals := make([]*model.Type, len(array))
		for i, element := range array {
			literals[i] = jsonLiteral(element)
		}

		values = append(values, model.Union(literals...))
	}

	if constant, ok := schema.Get("const"); ok {
		values = append(values, jsonLiteral(constant))
	}

	return values, nil
}

// compositions are the types of `allOf`, `anyOf`, `oneOf` and `if`/`then`/`else`, to intersect with the schema's.
func (c *converter) compositions(schema *jsonv.Object, pointer string, sub scope) ([]*model.Type, error) {
	var types []*model.Type

	for _, keyword := range []string{keywordAllOf, keywordAnyOf, keywordOneOf} {
		value, ok := schema.Get(keyword)
		if !ok {
			continue
		}

		members, err := c.convertAll(value, childPointer(pointer, keyword), sub)
		if err != nil {
			return nil, err
		}

		if keyword == keywordAllOf {
			types = append(types, members...)
		} else {
			types = append(types, model.Union(members...))
		}
	}

	conditional, err := c.conditional(schema, pointer, sub)
	if err != nil {
		return nil, err
	}

	return append(types, conditional), nil
}

// convertAll converts each schema of a non-empty array of them.
func (c *converter) convertAll(value jsonv.Value, pointer string, sub scope) ([]*model.Type, error) {
	array, err := readSchemaArray(value, pointer)
	if err != nil {
		return nil, err
	}

	members := make([]*model.Type, len(array))

	for i, member := range array {
		members[i], err = c.convert(member, indexPointer(pointer, i), sub)
		if err != nil {
			return nil, err
		}
	}

	return members, nil
}

// conditional is the type of `if`/`then`/`else`: values matching `if` must match `then`, others must match `else`.
// Unknown without an `if`.
func (c *converter) conditional(schema *jsonv.Object, pointer string, sub scope) (*model.Type, error) {
	if _, ok := schema.Get("if"); !ok {
		for _, keyword := range []string{keywordThen, keywordElse} {
			if _, ok := schema.Get(keyword); ok {
				err := c.strictError(quote(keyword)+" has no effect without \"if\"", childPointer(pointer, keyword))
				if err != nil {
					return nil, err
				}
			}
		}

		return model.UnknownType, nil
	}

	keywords := []string{"if", keywordThen, keywordElse}
	branches := make([]*model.Type, 0, len(keywords))

	for _, keyword := range keywords {
		value, ok := schema.Get(keyword)
		if !ok {
			branches = append(branches, model.UnknownType)

			continue
		}

		branch, err := c.convert(value, childPointer(pointer, keyword), sub)
		if err != nil {
			return nil, err
		}

		branches = append(branches, branch)
	}

	return model.Union(model.Intersection(branches[0], branches[1]), branches[2]), nil
}

// not narrows a type by `not`, which removes the values its schema accepts: all of them if it accepts every value
// (`not: {}` makes the type never), or its null and literal values. As a type only approximates some schemas (`oneOf`,
// `pattern`), a `not` narrows only by a schema its type is exact for, and leaves the type as it is otherwise: removing
// more than that schema accepts would reject valid values.
func (c *converter) not(schema *jsonv.Object, pointer string, converted *model.Type, sub scope) (*model.Type, error) {
	value, ok := schema.Get("not")
	if !ok {
		return converted, nil
	}

	notType, err := c.convert(value, childPointer(pointer, "not"), sub)
	if err != nil {
		return nil, err
	}

	excluded := []*model.Type{notType}
	if notType.Kind == model.KindUnion {
		excluded = notType.Members
	}

	if !isExact(value, excluded) {
		return converted, nil
	}

	if notType.Is(model.Unknown) {
		return model.NeverType, nil
	}

	for _, member := range excluded {
		if member.Kind != model.KindLiteral && !member.Is(model.Null) {
			return converted, nil
		}
	}

	return model.Exclude(converted, excluded), nil
}

// isExact reports whether the type of a schema, a union of members, is exactly the values it accepts. Its `type`,
// `const`, `enum` and `nullable` are converted exactly and annotations accept every value, but compositions and
// references, and the keywords of a type that a member has (`pattern` of a string), are only approximated.
func isExact(value jsonv.Value, members []*model.Type) bool {
	schema, ok := value.(*jsonv.Object)
	if !ok {
		return true
	}

	for _, keyword := range schema.SortedKeys() {
		if approximateKeywords[keyword] {
			return false
		}

		for _, family := range typeKeywords[keyword] {
			if slices.ContainsFunc(members, func(member *model.Type) bool { return isConstrained(family, member) }) {
				return false
			}
		}
	}

	return true
}

// isConstrained reports whether the keywords of a type (e.g. `pattern` of strings) can reject some values of a member
// of a type: of any member but null and the literals of other types.
func isConstrained(family jsonType, member *model.Type) bool {
	if member.Kind != model.KindLiteral {
		return !member.Is(model.Null)
	}

	switch member.Literal.(type) {
	case string:
		return family == typeString
	case float64, int64:
		return family == typeNumber
	default:
		return false
	}
}

// isNullable reports whether a schema has OpenAPI 3.0's `nullable: true`, which adds null to its types.
func (c *converter) isNullable(schema *jsonv.Object, pointer string) (bool, error) {
	value, ok := schema.Get("nullable")
	if c.dialectOf(pointer) != OpenAPI30 || !ok {
		return false, nil
	}

	nullable, isBoolean := value.(bool)
	if !isBoolean {
		return false, gerr.Invalid("nullable must be a boolean", childPointer(pointer, "nullable"))
	}

	return nullable, nil
}

// nullable adds null to converted, the type of a schema with `nullable: true`. An `enum` (or `const`) lists every
// value, so without null it leaves `nullable` no effect, which fails in strict mode, as OpenAPI clarifies
// (https://github.com/OAI/OpenAPI-Specification/blob/3.0.3/proposals/003_Clarify-Nullable.md).
func (c *converter) nullable(schema *jsonv.Object, pointer string, converted *model.Type) (*model.Type, error) {
	enum, hasEnum := schema.Get("enum")
	values, _ := enum.([]jsonv.Value)
	constant, hasConst := schema.Get("const")

	if (hasEnum && !slices.Contains(values, nil)) || (hasConst && constant != nil) {
		return converted, c.strictError(
			`"nullable" has no effect, as the enum or const does not include null`, childPointer(pointer, "nullable"),
		)
	}

	return model.Union(converted, model.NullType), nil
}

// typed is the type of a schema's values of one JSON type, constrained by that type's keywords.
func (c *converter) typed(schema *jsonv.Object, pointer string, valueType jsonType, sub scope) (*model.Type, error) {
	//nolint:exhaustive // The default is null, the only type left
	switch valueType {
	case typeString:
		return c.string(schema, pointer)
	case typeNumber, typeInteger:
		return c.number(schema, pointer, valueType)
	case typeArray:
		return c.array(schema, pointer)
	case typeObject:
		return c.objectType(schema, pointer, sub)
	case typeBoolean:
		return model.BooleanType, nil
	default:
		return model.NullType, nil
	}
}

// string is the type of a schema's strings.
func (c *converter) string(schema *jsonv.Object, pointer string) (*model.Type, error) {
	minLength, err := readCount(schema, "minLength", pointer)
	if err != nil {
		return nil, err
	}

	maxLength, err := readCount(schema, "maxLength", pointer)
	if err != nil {
		return nil, err
	}

	if maxLength >= 0 && minLength > maxLength {
		return c.contradiction(`"minLength" is greater than "maxLength"`, pointer)
	}

	value, ok := schema.Get("pattern")
	if !ok {
		return model.StringType, nil
	}

	pattern, err := readPattern(value, childPointer(pointer, "pattern"))
	if err != nil {
		return nil, err
	}

	return patternType(pattern), nil
}
