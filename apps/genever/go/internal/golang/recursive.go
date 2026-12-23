package golang

import (
	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

// findRecursiveAliases finds the named types written as aliases of a type that leads back to them, such as a nullable
// tree, and reserves the names their values are declared as. Go has no recursive aliases but through a defined type
// (https://go.dev/ref/spec#Alias_declarations), and its compiler fails on one that is a type argument, as in
// `Optional[Tree]`, before it is resolved (https://go.dev/issue/78296), so these are referred to by the types they
// stand for.
func (g *generator) findRecursiveAliases() {
	edges := make(map[string]map[string]bool, len(g.named))
	for name, typ := range g.named {
		edges[name] = map[string]bool{}
		addReferences(typ, edges[name])
	}

	for _, name := range sortedKeys(g.named) {
		rest, nullable := g.splitNull(g.named[name])
		if (!nullable && rest.Kind != model.KindReference) || !leadsTo(edges, name, name, map[string]bool{}) {
			continue
		}

		g.recursiveAliases[name] = ""
		if rest.Kind != model.KindReference {
			g.recursiveAliases[name] = g.names.reserve(name + "Value")
		}
	}
}

// referenceType is the Go type of a reference: the name, or what a recursive alias stands for.
func (g *generator) referenceType(name string) string {
	value, ok := g.recursiveAliases[name]
	if !ok {
		return name
	}

	rest, nullable := g.splitNull(g.named[name])
	if rest.Kind == model.KindReference {
		value = g.referenceType(rest.Name)
	}

	if nullable {
		return "*" + value
	}

	return value
}

// addReferences adds the names a type refers to.
func addReferences(typ *model.Type, names map[string]bool) {
	if typ == nil {
		return
	}

	if typ.Kind == model.KindReference {
		names[typ.Name] = true
	}

	addReferences(typ.Element, names)
	addReferences(typ.Rest, names)

	for _, property := range typ.Properties {
		addReferences(property.Type, names)
	}

	for _, signature := range typ.Index {
		addReferences(signature.Value, names)
	}

	for _, element := range typ.Elements {
		addReferences(element.Type, names)
	}

	for _, member := range typ.Members {
		addReferences(member, names)
	}
}

// leadsTo reports whether a named type refers to target, itself or through the types it refers to.
func leadsTo(edges map[string]map[string]bool, from, target string, seen map[string]bool) bool {
	for next := range edges[from] {
		if next == target {
			return true
		}

		if !seen[next] {
			seen[next] = true

			if leadsTo(edges, next, target, seen) {
				return true
			}
		}
	}

	return false
}
