package golang

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/JacobLey/leyman/apps/genever/go/internal/jsonv"
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// A variant of a union: a Go type holding some of its values.
type variant struct {
	goType string
	// class of the JSON values it holds, or ClassNone for values of any class.
	class model.Class
	// tags are the discriminator values of an object variant, of the property tagProperty.
	tags        []any
	tagProperty string
}

// Kinds of JSON values, as geneverKind returns them, by class.
//
//nolint:gochecknoglobals // Never changed
var kinds = []struct {
	class model.Class
	kind  byte
}{
	{model.ClassNull, 'n'},
	{model.ClassBoolean, 'b'},
	{model.ClassNumber, 'f'},
	{model.ClassString, 's'},
	{model.ClassArray, 'a'},
	{model.ClassObject, 'o'},
}

func members(typ *model.Type) []*model.Type {
	if typ.Kind == model.KindUnion {
		return typ.Members
	}

	return []*model.Type{typ}
}

// declareUnion writes a union as a struct holding one of its variants, behind an interface only they implement, and
// reads its JSON into the variant whose class it is, and of several, the one its discriminator names or its shape fits. A union of only literals of one class is a type of that class instead, as
// literalVariant declares them: an enum of strings or numbers, or a boolean.
func (g *generator) declareUnion(name string, doc *model.Doc, typ *model.Type) {
	all := members(typ)
	if class, ok := literalClass(all); ok {
		g.declareLiterals(name, doc, class, all)

		return
	}

	write := g.reserveDecl()
	iface := g.names.reserve(name + "Variant")
	marker := "is" + iface
	variants := g.variants(name, marker, all)

	var decl strings.Builder

	if comment := docComment(doc); comment != "" {
		decl.WriteString(comment + "//\n")
	}

	variantNames := make([]string, len(variants))
	for i, item := range variants {
		variantNames[i] = item.goType
	}

	fmt.Fprintf(&decl, "// %s holds one of: %s.\ntype %s struct {\n\tValue %s\n}\n\n",
		name, strings.Join(variantNames, ", "), name, iface)
	fmt.Fprintf(&decl, "// %s is a variant of %s.\ntype %s interface {\n\t%s()\n}\n\n", iface, name, iface, marker)
	fmt.Fprintf(&decl, "// MarshalJSON writes the variant.\nfunc (s %[1]s) MarshalJSON() ([]byte, error) {\n"+
		"\tif s.Value == nil {\n\t\treturn nil, errors.New(\"genever: %[1]s has no value\")\n\t}\n"+
		"\treturn %[2]s.Marshal(s.Value)\n}\n\n", name, g.json())
	g.imports["errors"] = true
	decl.WriteString(g.unionUnmarshal(name, typ, variants))
	write(decl.String())
}

// variantMembers groups the members of a union into its variants: each member, and the literals of each class together,
// in the place of the first.
func variantMembers(all []*model.Type) [][]*model.Type {
	groups := [][]*model.Type{}
	literals := map[model.Class]int{}

	for _, member := range all {
		if member.Kind == model.KindLiteral {
			if position, ok := literals[member.Class()]; ok {
				groups[position] = append(groups[position], member)

				continue
			}

			literals[member.Class()] = len(groups)
		}

		groups = append(groups, []*model.Type{member})
	}

	return groups
}

// variants makes a variant of each group of variantMembers.
func (g *generator) variants(union, marker string, all []*model.Type) []variant {
	tagProperty, tags := g.discriminator(all)

	var result []variant

	literals := map[int][]*model.Type{}

	for position, group := range variantMembers(all) {
		member := group[0]
		if member.Kind == model.KindLiteral {
			// Named once every other variant is
			literals[position] = group

			result = append(result, variant{goType: "", class: member.Class(), tags: nil, tagProperty: ""})

			continue
		}

		hint := union + g.variantSuffix(member)
		memberTags := tags[member]

		if memberTags != nil {
			hint = union + Identifier(fmt.Sprint(memberTags[0]), "Value")
		}

		item := g.variantOf(member, hint, marker)
		item.tags, item.tagProperty = memberTags, tagProperty
		result = append(result, item)
	}

	for i, item := range result {
		if item.goType == "" {
			result[i].goType = g.literalVariant(union, marker, item.class, literals[i])
		}
	}

	return result
}

func (g *generator) variantSuffix(member *model.Type) string {
	switch member.Class() {
	case model.ClassString:
		return "String"
	case model.ClassNumber:
		if member.Is(model.Integer) {
			return "Integer"
		}

		return "Number"
	case model.ClassBoolean:
		return "Boolean"
	case model.ClassArray:
		return "Array"
	case model.ClassObject:
		return "Object"
	case model.ClassNull, model.ClassNone:
	}

	if g.isObjectish(member) {
		return "Object"
	}

	return "Value"
}

// variantOf makes a member of a union a variant: a type of the file with the union's marker method.
func (g *generator) variantOf(member *model.Type, hint, marker string) variant {
	result := variant{goType: "", class: g.memberClass(member), tags: nil, tagProperty: ""}

	if member.Kind == model.KindReference && g.aliases[member.Name] {
		result.goType = g.wrap(g.names.reserve(hint), g.referenceType(member.Name))
	} else {
		result.goType = g.variantType(g.goType(member, hint), hint)
	}

	g.markers[result.goType] = append(g.markers[result.goType], marker)

	return result
}

// variantType is a type of the file that a union's marker method can be declared on, holding values of goType: a
// named type of the document that isn't an alias (defined, even if not declared yet) is one, and other types are
// defined from goType, or wrapped where that would lose its methods.
func (g *generator) variantType(goType, hint string) string {
	switch {
	case g.defined[goType] || g.named[goType] != nil:
		return goType
	case hasJSONMethods(goType):
		return g.wrap(g.names.reserve(hint), goType)
	default:
		wrapper := g.names.reserve(hint)
		g.defined[wrapper] = true
		g.decls = append(g.decls, g.defineType(wrapper, goType))

		return wrapper
	}
}

// hasJSONMethods reports whether a Go type reads and writes JSON with methods of its own, which a type defined from it
// doesn't have (https://go.dev/ref/spec#Type_definitions): `type V Null` would read any object, as an empty struct.
func hasJSONMethods(goType string) bool {
	return goType == "json.RawMessage" || goType == helperNull || goType == helperNever ||
		strings.HasPrefix(goType, helperOptional+"[")
}

// wrap declares a struct holding a value of a type that can't have the union's methods, such as an alias.
func (g *generator) wrap(name, inner string) string {
	g.defined[name] = true
	encoding := g.json()
	g.decls = append(g.decls, fmt.Sprintf(`// %[1]s holds a %[2]s.
type %[1]s struct {
	Value %[2]s
}

// MarshalJSON writes the value.
func (s %[1]s) MarshalJSON() ([]byte, error) {
	return %[3]s.Marshal(s.Value)
}

// UnmarshalJSON reads the value.
func (s *%[1]s) UnmarshalJSON(data []byte) error {
	return %[3]s.Unmarshal(data, &s.Value)
}`, name, inner, encoding))

	return name
}

// memberClass is the class of a union member's values, or ClassNone if it holds more than one.
func (g *generator) memberClass(member *model.Type) model.Class {
	if g.includesNull(member) {
		return model.ClassNone
	}

	resolved := g.resolve(member)
	if g.isObjectish(resolved) {
		return model.ClassObject
	}

	return resolved.Class()
}

// literalClass is the class of a union's members, if every one is a literal of that class.
func literalClass(all []*model.Type) (model.Class, bool) {
	for _, member := range all {
		if member.Kind != model.KindLiteral || member.Class() != all[0].Class() {
			return model.ClassNone, false
		}
	}

	return all[0].Class(), true
}

// literalVariant makes a variant of the literals of a class.
func (g *generator) literalVariant(union, marker string, class model.Class, literals []*model.Type) string {
	var suffix string

	switch class {
	case model.ClassString:
		suffix = "String"
	case model.ClassNumber:
		suffix = "Number"
	// Literals are strings, numbers or booleans
	case model.ClassBoolean, model.ClassNone, model.ClassNull, model.ClassArray, model.ClassObject:
		suffix = "Boolean"
	}

	name := g.names.reserve(union + suffix)
	g.declareLiterals(name, nil, class, literals)
	g.markers[name] = append(g.markers[name], marker)

	return name
}

// declareLiterals writes the literals of a class as a type: an enum of strings or numbers, with a constant for each, or
// a boolean, as Go has true and false already.
func (g *generator) declareLiterals(name string, doc *model.Doc, class model.Class, literals []*model.Type) {
	switch class {
	case model.ClassString:
		g.declareEnum(name, doc, goString, literals)
	case model.ClassNumber:
		g.declareEnum(name, doc, g.numberType(model.Union(literals...)), literals)
	// Literals are strings, numbers or booleans
	case model.ClassBoolean, model.ClassNone, model.ClassNull, model.ClassArray, model.ClassObject:
		g.defined[name] = true
		g.decls = append(g.decls, docComment(doc)+fmt.Sprintf("type %s %s", name, goBool))
	}
}

// declareEnum writes a type with a constant for each literal.
func (g *generator) declareEnum(name string, doc *model.Doc, base string, literals []*model.Type) {
	g.defined[name] = true

	var decl strings.Builder

	decl.WriteString(docComment(doc))
	fmt.Fprintf(&decl, "type %s %s\n\nconst (\n", name, base)

	for _, literal := range literals {
		constant := g.names.reserve(name + constantSuffix(literal.Literal))
		fmt.Fprintf(&decl, "\t%s %s = %s\n", constant, name, goLiteral(literal.Literal))
	}

	decl.WriteString(")")
	g.decls = append(g.decls, decl.String())
}

func constantSuffix(value any) string {
	if text, isString := value.(string); isString {
		return Identifier(text, "Empty")
	}

	return strings.NewReplacer("-", "Minus", ".", "Point", "+", "", "e", "E").Replace(jsonv.Stringify(value))
}

// goLiteral writes a literal value as a Go constant expression.
func goLiteral(value any) string {
	if text, isString := value.(string); isString {
		return strconv.Quote(text)
	}

	return jsonv.Stringify(value)
}

// discriminator finds a property every object member of a union requires, with literal values that tell them apart.
// It returns the property and each member's values, or no tags if there is no such property.
func (g *generator) discriminator(all []*model.Type) (string, map[*model.Type][]any) {
	objects := slices.DeleteFunc(slices.Clone(all), func(member *model.Type) bool {
		return g.memberClass(member) != model.ClassObject
	})

	if len(objects) < 2 { //nolint:mnd // A discriminator tells at least two apart
		return "", nil
	}

	first, _ := g.shape(objects[0])
	for _, candidate := range first {
		if tags := g.tagsOf(objects, candidate.Name); tags != nil {
			return candidate.Name, tags
		}
	}

	return "", nil
}

// tagsOf returns each object member's literal values of a property, or nil if one doesn't require it with literal
// values, or two share a value.
func (g *generator) tagsOf(objects []*model.Type, name string) map[*model.Type][]any {
	tags := map[*model.Type][]any{}
	seen := map[string]bool{}

	for _, object := range objects {
		properties, _ := g.shape(object)
		index := slices.IndexFunc(properties, func(property model.Property) bool { return property.Name == name })

		if index < 0 || properties[index].Optional {
			return nil
		}

		for _, value := range members(g.resolve(properties[index].Type)) {
			if value.Kind != model.KindLiteral || seen[taggedLiteral(value.Literal)] {
				return nil
			}

			seen[taggedLiteral(value.Literal)] = true
			tags[object] = append(tags[object], value.Literal)
		}
	}

	return tags
}

// unionUnmarshal reads a value into the only variant of its kind, or the one its discriminator names, or, of several
// variants, into the one geneverPick finds its shape fits best.
func (g *generator) unionUnmarshal(name string, typ *model.Type, variants []variant) string {
	var body strings.Builder

	// The positions of the variants only a value's shape tells apart
	picks := map[int]bool{}

	for _, kind := range kinds {
		candidates := candidatesOf(variants, kind.class)

		switch {
		case len(candidates) == 0:
		case len(candidates) == 1:
			fmt.Fprintf(&body, "\tcase '%c':\n%s", kind.kind, g.decodeInto(variants[candidates[0]].goType))
		case areTagged(variants, candidates):
			fmt.Fprintf(&body, "\tcase '%c':\n%s", kind.kind, g.decodeTagged(variants, candidates))
		default:
			for _, position := range candidates {
				picks[position] = true
			}
		}
	}

	code := fmt.Sprintf("// UnmarshalJSON reads a value into the variant that holds it.\n"+
		"func (s *%s) UnmarshalJSON(data []byte) error {\n", name)
	if body.Len() > 0 {
		code += fmt.Sprintf("\tswitch %s(data) {\n%s\t}\n", g.use(helperKind), body.String())
	}

	if len(picks) > 0 {
		code += g.decodePicked(name, g.shapes.of(typ, name), variants, picks)
	}

	return code + fmt.Sprintf("\treturn %s(%q)\n}", g.use(helperNoMatch), name)
}

// areTagged reports whether a discriminator tells each of the candidates apart.
func areTagged(variants []variant, candidates []int) bool {
	return !slices.ContainsFunc(candidates, func(position int) bool { return variants[position].tags == nil })
}

// candidatesOf are the positions of the variants that may hold values of a class.
func candidatesOf(variants []variant, class model.Class) []int {
	var candidates []int

	for position, item := range variants {
		if item.class == class || item.class == model.ClassNone {
			candidates = append(candidates, position)
		}
	}

	return candidates
}

// decodeInto reads the value into a variant.
func (g *generator) decodeInto(goType string) string {
	return fmt.Sprintf("\t\tvar value %s\n\t\tif err := %s.Unmarshal(data, &value); err != nil {\n\t\t\treturn err\n"+
		"\t\t}\n\t\ts.Value = value\n\t\treturn nil\n", goType, g.json())
}

// decodeTagged reads an object into the variant its discriminator names.
func (g *generator) decodeTagged(variants []variant, candidates []int) string {
	var body strings.Builder

	encoding := g.json()
	fmt.Fprintf(&body, "\t\tvar keys map[string]%[1]s.RawMessage\n\t\tif err := %[1]s.Unmarshal(data, &keys); err != nil {\n"+
		"\t\t\treturn err\n\t\t}\n\t\tvar tag any\n\t\t_ = %[1]s.Unmarshal(keys[%[2]q], &tag)\n\t\tswitch tag {\n",
		encoding, variants[candidates[0]].tagProperty)

	for _, position := range candidates {
		item := variants[position]
		values := make([]string, len(item.tags))

		for i, tag := range item.tags {
			values[i] = taggedLiteral(tag)
		}

		fmt.Fprintf(&body, "\t\tcase %s:\n%s", strings.Join(values, ", "), indent(g.decodeInto(item.goType)))
	}

	body.WriteString("\t\t}\n")

	return body.String()
}

// decodePicked reads the value into the variant geneverPick finds, of those of a kind several variants are.
func (g *generator) decodePicked(name, shape string, variants []variant, picks map[int]bool) string {
	var body strings.Builder

	fmt.Fprintf(&body, "\tvariant, err := %s(data, %q, %q)\n\tif err != nil {\n\t\treturn err\n\t}\n\tswitch variant {\n",
		g.use(helperPick), name, shape)

	for i, item := range variants {
		if picks[i] {
			fmt.Fprintf(&body, "\tcase %d:\n%s", i, g.decodeInto(item.goType))
		}
	}

	body.WriteString("\t}\n")

	return body.String()
}

func stringSlice(items []string) string {
	quoted := make([]string, len(items))
	for i, item := range items {
		quoted[i] = strconv.Quote(item)
	}

	return "[]string{" + strings.Join(quoted, ", ") + "}"
}

// taggedLiteral writes a discriminator value as it decodes into `any`: numbers are float64.
func taggedLiteral(value any) string {
	if number, ok := jsonv.Float(value); ok {
		return "float64(" + jsonv.FormatNumber(number) + ")"
	}

	return goLiteral(value)
}
