package model

import (
	"slices"
	"strings"
)

// A Closer is what a closed part of an intersection allows beyond its properties, as closerOf reads it.
type Closer struct {
	// Member is the closed part.
	Member *Type
	// IsAllowed reports whether it allows a key a property of another part has: one it names, when it is closed to its
	// own keys (ClosureOwn), or any otherwise.
	IsAllowed func(name string) bool
	// Keys are the keys of its index signatures, and of those it dropped: all the keys it allows beyond its properties,
	// or the other parts' too when it is closed to the keys they evaluate.
	Keys []*Type
}

// CanMatchPattern reports whether the key of a `patternProperties` index signature may match a name: false only if the
// pattern doesn't match it. A key of string stands for a pattern that isn't read as a template.
func CanMatchPattern(key *Type, name string) bool {
	return key.Kind != KindTemplate || isInTemplate(key.Parts, name)
}

// isInTemplate reports whether a template string type holds text.
func isInTemplate(parts []TemplatePart, text string) bool {
	if len(parts) == 0 {
		return text == ""
	}

	part, rest := parts[0], parts[1:]
	if !part.IsString {
		after, found := strings.CutPrefix(text, part.Text)

		return found && isInTemplate(rest, after)
	}

	// Any string, so the rest may match from any position on
	for i := range len(text) + 1 {
		if isInTemplate(rest, text[i:]) {
			return true
		}
	}

	return false
}

// allowsKey reports whether a closed object allows a key: by a property, or an index signature that may match it,
// unless its values are never, or one it dropped.
func (t *Type) allowsKey(name string) bool {
	return slices.ContainsFunc(t.Properties, func(property Property) bool { return property.Name == name }) ||
		slices.ContainsFunc(t.Index, func(signature Index) bool {
			return !signature.Value.Is(Never) && CanMatchPattern(signature.Key, name)
		}) ||
		slices.ContainsFunc(t.Dropped, func(key *Type) bool { return CanMatchPattern(key, name) })
}

// CloserOf reads what a closed part of an intersection allows: an object with a Closure or without index signatures,
// or a union of them, as of an `enum` of objects, which allows a key any of them does. It reports false when the part
// isn't closed.
func CloserOf(member *Type) (Closer, bool) {
	if member.Kind == KindObject {
		if member.Closure == ClosureNone && len(member.Index) > 0 {
			return Closer{Member: nil, IsAllowed: nil, Keys: nil}, false
		}

		closer := Closer{Member: member, IsAllowed: anyKey, Keys: make([]*Type, len(member.Index))}
		for i, signature := range member.Index {
			closer.Keys[i] = signature.Key
		}

		closer.Keys = append(closer.Keys, member.Dropped...)

		if member.Closure == ClosureOwn {
			closer.IsAllowed = member.allowsKey
		}

		return closer, true
	}

	if member.Kind != KindUnion {
		return Closer{Member: nil, IsAllowed: nil, Keys: nil}, false
	}

	predicates := make([]func(string) bool, len(member.Members))
	union := Closer{Member: member, IsAllowed: func(name string) bool {
		return slices.ContainsFunc(predicates, func(isAllowed func(string) bool) bool { return isAllowed(name) })
	}, Keys: nil}

	for position, part := range member.Members {
		closer, ok := CloserOf(part)
		if !ok {
			return Closer{Member: nil, IsAllowed: nil, Keys: nil}, false
		}

		union.Keys = append(union.Keys, closer.Keys...)
		predicates[position] = closer.IsAllowed
	}

	return union, true
}

// anyKey allows every key, as a part closed to the keys the others evaluate allows their properties.
func anyKey(string) bool {
	return true
}

// closersOf reads the closed parts of an intersection, as CloserOf.
func closersOf(members []*Type) []Closer {
	var closers []Closer

	for _, member := range members {
		if closer, ok := CloserOf(member); ok {
			closers = append(closers, closer)
		}
	}

	return closers
}

// Admits reports whether every closer but the part itself allows a key, by name, as of a property.
func Admits(closers []Closer, part *Type, name string) bool {
	return !slices.ContainsFunc(closers, func(closer Closer) bool {
		return closer.Member != part && !closer.IsAllowed(name)
	})
}

// AdmitsIndex reports whether every closer but the part itself allows the keys of an index signature: by one of the
// same keys, or of every key. TypeScript and the struct apply every index signature a key matches, so one of keys a
// closed part has none of would allow keys it doesn't.
func AdmitsIndex(closers []Closer, part *Type, signature Index) bool {
	return admitsKey(closers, part, signature.Key)
}

// admitsKey reports whether every closer but the part itself allows the keys of an index signature, by its key.
func admitsKey(closers []Closer, part, key *Type) bool {
	return !slices.ContainsFunc(closers, func(closer Closer) bool {
		return closer.Member != part && !slices.ContainsFunc(closer.Keys, func(allowed *Type) bool {
			return allowed.Is(String) || allowed.Key() == key.Key()
		})
	})
}

// closeTo removes from an object of an intersection the keys a closed part other than itself doesn't allow: index
// signatures of keys it has none of, and, of a part closed to its own keys, the properties it doesn't name. An optional
// property is dropped, and a required one makes the object never, as `additionalProperties` reads only the
// `properties` beside it. So `{ "allOf": [{ "properties": { "a": {} }, "additionalProperties": false },
// { "properties": { "b": {} } }] }` allows only `a`. A part closed to the keys the others evaluate
// (`unevaluatedProperties`) leaves their properties as they are. The object keeps the keys of the index signatures it
// drops, as it allows them itself: of an object with `additionalProperties: true` beside a union of closed objects, the
// keys left are those of the union, not only the properties beside `additionalProperties`.
func closeTo(object *Type, closers []Closer) *Type {
	properties := slices.DeleteFunc(slices.Clone(object.Properties), func(property Property) bool {
		return !Admits(closers, object, property.Name)
	})
	if slices.ContainsFunc(object.Properties, func(property Property) bool {
		return !property.Optional && !Admits(closers, object, property.Name)
	}) {
		return NeverType
	}

	index := slices.DeleteFunc(slices.Clone(object.Index), func(signature Index) bool {
		return !AdmitsIndex(closers, object, signature)
	})

	if len(properties) == len(object.Properties) && len(index) == len(object.Index) {
		return object
	}

	return closedDropping(object, properties, index, object.Closure)
}

// closedDropping is an object with some of its properties and index signatures, that still allows the keys of the index
// signatures it dropped, now or before.
func closedDropping(object *Type, properties []Property, index []Index, closure Closure) *Type {
	closed := Closed(properties, index, closure)
	closed.Dropped = slices.Clone(object.Dropped)

	for _, signature := range object.Index {
		if !signature.Value.Is(Never) && !slices.ContainsFunc(index, func(kept Index) bool { return kept.Key == signature.Key }) {
			closed.Dropped = append(closed.Dropped, signature.Key)
		}
	}

	return closed
}

// stillDropped are the dropped keys of an object, closed from original, that the other objects of its intersection allow
// too. A union isn't merged with it, so it closes what is left by itself.
func stillDropped(object, original *Type, closers []Closer) []*Type {
	objects := slices.DeleteFunc(slices.Clone(closers), func(closer Closer) bool { return closer.Member.Kind != KindObject })

	return slices.DeleteFunc(slices.Clone(object.Dropped), func(key *Type) bool {
		return !admitsKey(objects, original, key)
	})
}

// RejectedRequired returns the first property an object of an intersection requires that a part closed to its own
// keys doesn't allow, which leaves the intersection no value. Only objects are read, not the branches of a union, of
// which another may hold.
func RejectedRequired(members []*Type) (string, bool) {
	flat := flatten(KindIntersection, members)
	closers := closersOf(flat)

	for _, member := range flat {
		if member.Kind != KindObject {
			continue
		}

		for _, property := range member.Properties {
			if !property.Optional && !Admits(closers, member, property.Name) {
				return property.Name, true
			}
		}
	}

	return "", false
}

// CloseEvaluated closes the objects of a type that are closed to the keys the parts of their intersection evaluate
// (ClosureEvaluated) to their own keys, as every part is merged into them by now. Unless a reference keeps a named type
// beside them, whose keys they allow but don't name: then the type is left as it is.
func CloseEvaluated(t *Type) *Type {
	if hasReference(t) {
		return t
	}

	return closeMerged(t)
}

// hasReference reports whether a type is a reference, or a union or intersection with one.
func hasReference(t *Type) bool {
	return t.Kind == KindReference ||
		((t.Kind == KindUnion || t.Kind == KindIntersection) && slices.ContainsFunc(t.Members, hasReference))
}

// closeMerged closes the objects closed to the keys of their intersection to their own keys, as CloseEvaluated does.
func closeMerged(typ *Type) *Type {
	switch typ.Kind {
	case KindObject:
		if typ.Closure == ClosureEvaluated {
			return closedDropping(typ, typ.Properties, typ.Index, ClosureOwn)
		}
	case KindUnion, KindIntersection:
		members := make([]*Type, len(typ.Members))
		for position, member := range typ.Members {
			members[position] = closeMerged(member)
		}

		if typ.Kind == KindUnion {
			return Union(members...)
		}

		return Intersection(members...)
	case KindKeyword, KindTuple, KindArray, KindLiteral, KindReference, KindTemplate:
	}

	return typ
}
