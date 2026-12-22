package model_test

import (
	"testing"

	"github.com/JacobLey/leyman/apps/genever/go/internal/model"
)

func own(index []model.Index, properties ...model.Property) *model.Type {
	return model.Closed(properties, index, model.ClosureOwn)
}

func signature(key, value *model.Type) model.Index {
	return model.Index{Key: key, Value: value}
}

func TestCanMatchPattern(t *testing.T) {
	t.Parallel()

	contains := model.Template([]model.TemplatePart{{Text: "", IsString: true}, {Text: "b", IsString: false}})
	cases := []struct {
		key  *model.Type
		name string
		want bool
	}{
		{model.StringType, "anything", true},
		{template("x-"), "x-a", true},
		{template("x-"), "y-a", false},
		{contains, "ab", true},
		{contains, "ba", false},
	}

	for _, testCase := range cases {
		if got := model.CanMatchPattern(testCase.key, testCase.name); got != testCase.want {
			t.Errorf("%s matches %q: got %t", testCase.key.Key(), testCase.name, got)
		}
	}
}

// A part closed to its own keys keeps only the properties and index signatures it allows of the others, where one
// closed to the keys the others evaluate keeps their properties.
func TestIntersectionClosesToOwnKeys(t *testing.T) {
	t.Parallel()

	closed := own(nil, prop("a", model.StringType, true))
	other := model.Object(
		[]model.Property{prop("b", model.NumberType, true)},
		[]model.Index{signature(model.StringType, model.UnknownType)},
	)

	expectSame(t, model.Intersection(closed, other), closed)
	expectSame(t, model.Intersection(closed, object(prop("b", model.NumberType, false))), model.NeverType)

	patterns := own([]model.Index{signature(template("x-"), model.StringType), signature(template("y-"), model.NeverType)})
	open := []model.Index{signature(model.StringType, model.UnknownType)}
	expectSame(t,
		model.Intersection(patterns, model.Object(
			[]model.Property{prop("x-a", model.UnknownType, true), prop("y-a", model.UnknownType, true)}, open,
		)),
		own(
			[]model.Index{signature(template("x-"), model.StringType), signature(template("y-"), model.NeverType)},
			prop("x-a", model.UnknownType, true),
		),
	)

	evaluated := model.Closed(nil, nil, model.ClosureEvaluated)
	expectSame(t,
		model.Intersection(evaluated, other),
		model.Closed([]model.Property{prop("b", model.NumberType, true)}, nil, model.ClosureEvaluated),
	)

	enum := model.Union(own(nil, prop("a", lit(1.0), false)), own(nil, prop("b", lit(2.0), false)))
	expectSame(t,
		model.Intersection(enum, object(prop("a", model.UnknownType, true), prop("c", model.UnknownType, true))),
		model.Intersection(enum, object(prop("a", model.UnknownType, true))),
	)
}

func TestCloserOf(t *testing.T) {
	t.Parallel()

	if _, ok := model.CloserOf(model.StringType); ok {
		t.Error("string is closed")
	}

	if _, ok := model.CloserOf(model.Union(object(), model.ObjectType)); ok {
		t.Error("a union with any object is closed")
	}

	closer, ok := model.CloserOf(model.Closed(nil, []model.Index{signature(template("x-"), model.StringType)},
		model.ClosureEvaluated))
	if !ok || !closer.IsAllowed("b") || len(closer.Keys) != 1 {
		t.Errorf("got %v", closer)
	}
}

func TestRejectedRequired(t *testing.T) {
	t.Parallel()

	closed := own(nil, prop("a", model.StringType, false))

	name, rejected := model.RejectedRequired([]*model.Type{
		model.Intersection(closed, model.Reference("A")),
		model.Union(object(prop("c", model.UnknownType, false)), model.NullType),
		object(prop("b", model.UnknownType, false)),
	})
	if !rejected || name != "b" {
		t.Errorf("got %q, %t", name, rejected)
	}

	if name, rejected := model.RejectedRequired([]*model.Type{closed, object(prop("a", model.UnknownType, false))}); rejected {
		t.Errorf("got %q", name)
	}
}

func TestCloseEvaluated(t *testing.T) {
	t.Parallel()

	evaluated := model.Closed([]model.Property{prop("a", model.StringType, true)}, nil, model.ClosureEvaluated)
	closed := own(nil, prop("a", model.StringType, true))
	dependent := model.Union(object(prop("a", model.NeverType, true)), object(prop("b", model.UnknownType, false)))

	expectSame(t, model.CloseEvaluated(evaluated), closed)
	expectSame(t, model.CloseEvaluated(model.Union(evaluated, model.NullType)), model.Union(closed, model.NullType))
	expectSame(t, model.CloseEvaluated(model.Intersection(evaluated, dependent)), model.Intersection(closed, dependent))

	withReference := model.Intersection(evaluated, model.Reference("B"))
	expectSame(t, model.CloseEvaluated(withReference), withReference)
}

// An object keeps allowing the keys of an index signature it drops beside closed parts, so what they are intersected
// with next keeps the keys they name.
func TestIntersectionKeepsDroppedKeys(t *testing.T) {
	t.Parallel()

	key := prop("x-a", model.StringType, true)
	branches := model.Union(own(nil, key), own(nil, prop("a", model.StringType, true)))

	for name, open := range map[string]*model.Type{
		"every key":        own([]model.Index{signature(model.StringType, model.UnknownType)}),
		"keys of a prefix": own([]model.Index{signature(template("x-"), model.StringType), signature(template("a"), model.StringType)}),
		"unclosed":         model.Object(nil, []model.Index{signature(model.StringType, model.UnknownType)}),
	} {
		closed := model.Intersection(open, branches)

		if key, rejected := model.RejectedRequired([]*model.Type{closed, object(prop("x-a", model.StringType, false))}); rejected {
			t.Errorf("%s: required %q is rejected", name, key)
		}

		merged := model.Intersection(closed, object(key))
		if merged.Kind != model.KindIntersection || len(merged.Members[0].Properties) != 1 {
			t.Errorf("%s: lost the key of a later part: %s", name, merged.Key())
		}
	}

	// Never values allow none of the keys, dropped or not
	never := own([]model.Index{signature(template("x-"), model.NeverType)})
	expectSame(t, model.Intersection(never, own(nil, prop("a", model.StringType, true)), object(key)), own(nil))

	// One kept is not dropped
	kept := signature(template("x-"), model.StringType)
	expectSame(t, model.Intersection(own([]model.Index{kept, signature(template("y-"), model.StringType)}), own([]model.Index{kept})),
		own([]model.Index{kept}))

	// An object merged with the one that dropped the keys no longer allows them, unless it did too
	narrow := own(nil, prop("a", model.StringType, true))
	wide := own([]model.Index{signature(model.StringType, model.UnknownType)})
	expectSame(t, model.Intersection(model.Intersection(wide, narrow), object(key)), narrow)
}
