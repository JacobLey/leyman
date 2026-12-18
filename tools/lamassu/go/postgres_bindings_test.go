//nolint:exhaustruct_v5 // Hand-built scopes set only the fields their nodes read
package lamassu_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// Translator arguments, checked before any SQL is written.

func emptyLabPolicy(t *testing.T) *lamassu.Policy {
	t.Helper()

	empty := map[string]any{"columns": []string{"id"}, "allow": []any{}, "deny": []any{}, "boundary": []any{}}

	policy, err := lamassu.ParsePolicy(mustMarshal(labDocument(empty, empty)), labRuleCode())
	if err != nil {
		t.Fatal(err)
	}

	return policy
}

func TestPostgresBindings(t *testing.T) {
	t.Parallel()

	policy := emptyLabPolicy(t)

	for name, change := range map[string]func(item *lamassu.PostgresResource){
		"a resource without a table": func(item *lamassu.PostgresResource) { item.Table = "" },
		"a schema holding a NUL":     func(item *lamassu.PostgresResource) { item.Schema = "a\x00b" },
		"an unknown column":          func(item *lamassu.PostgresResource) { item.Columns["nope"] = "nope" },
		"a column of no name":        func(item *lamassu.PostgresResource) { item.Columns["kind"] = "" },
		"an unknown fact":            func(item *lamassu.PostgresResource) { item.Facts["nope"] = item.Facts["pinned"] },
		"a fact of no relation":      func(item *lamassu.PostgresResource) { item.Facts["opaque"] = item.Facts["pinned"] },
		"a relation without a table": func(item *lamassu.PostgresResource) { setRelation(item, "pinned", "Table", "") },
		"a relation missing a key":   func(item *lamassu.PostgresResource) { setRelation(item, "pinned", "Key", "") },
		"a relation without subject": func(item *lamassu.PostgresResource) { setRelation(item, "grant", "Subject", "") },
		"a subject it doesn't read":  func(item *lamassu.PostgresResource) { setRelation(item, "pinned", "Subject", "s") },
		"an element it doesn't read": func(item *lamassu.PostgresResource) { setRelation(item, "pinned", "Element", "e") },
		"fields it doesn't read":     func(item *lamassu.PostgresResource) { setRelation(item, "pinned", "Fields", "f") },
		"an unknown field":           func(item *lamassu.PostgresResource) { setRelation(item, "grant", "Fields", "nope") },
		"an unknown time column":     func(item *lamassu.PostgresResource) { item.Timestamptz = []string{"nope"} },
		"a time field it doesn't read": func(item *lamassu.PostgresResource) {
			setRelation(item, "pinned", "Timestamptz", "until")
		},
	} {
		bindings := labBindings("lab")
		item := bindings["item"]
		change(&item)
		bindings["item"] = item

		_, err := lamassu.NewPostgresTranslator(policy, bindings)
		expectKind(t, name, err, lamassu.KindUsage)
	}

	unknown := labBindings("lab")
	unknown["nope"] = unknown["item"]

	_, err := lamassu.NewPostgresTranslator(policy, unknown)
	expectKind(t, "an unknown resource", err, lamassu.KindUsage)

	_, err = lamassu.NewPostgresTranslator(nil, labBindings("lab"))
	expectKind(t, "no policy", err, lamassu.KindUsage)
}

// setRelation changes one part of a fact's relation: "Key" drops its key, "Timestamptz" binds the named field as a
// time, and "Fields" maps the named field.
func setRelation(item *lamassu.PostgresResource, fact, part, value string) {
	relation := item.Facts[fact]

	switch part {
	case "Table":
		relation.Table = value
	case "Key":
		relation.Key = map[string]string{}
	case "Subject":
		relation.Subject = value
	case "Element":
		relation.Element = value
	case "Timestamptz":
		relation.Timestamptz = []string{value}
	default:
		relation.Fields = map[string]string{value: "column"}
	}

	item.Facts[fact] = relation
}

func labScope(filter lamassu.Filter) lamassu.Scope {
	return lamassu.Scope{
		Resource: "item", Views: []string{"base"}, Subject: int64(1), Widened: []lamassu.Widened{}, Exact: true,
		Branches: []lamassu.Filter{filter}, Filter: lamassu.Filter{Op: "const", Value: true},
	}
}

func TestPostgresArguments(t *testing.T) {
	t.Parallel()

	policy := emptyLabPolicy(t)

	translator, err := lamassu.NewPostgresTranslator(policy, labBindings(""))
	if err != nil {
		t.Fatal(err)
	}

	scope := labScope(lamassu.Filter{Op: "const", Value: true})

	for name, options := range map[string]lamassu.WhereOptions{
		"an alias of a capital":     {Alias: "T", FirstParameter: 0, Shape: ""},
		"an alias of a digit":       {Alias: "1t", FirstParameter: 0, Shape: ""},
		"a negative parameter":      {Alias: "", FirstParameter: -1, Shape: ""},
		"an unknown subquery shape": {Alias: "", FirstParameter: 0, Shape: "exists"},
	} {
		_, err := translator.Where(scope, options)
		expectKind(t, name, err, lamassu.KindUsage)
	}

	for name, options := range map[string]lamassu.PageQueryOptions{
		"no limit":                 {Limit: 0, After: nil, Order: nil},
		"an unknown direction":     {Limit: 1, After: nil, Order: []lamassu.PageOrder{{Column: "id", Direction: "up"}}},
		"a column no view shows":   {Limit: 1, After: nil, Order: []lamassu.PageOrder{{Column: "kind", Direction: lamassu.Asc}}},
		"after of no key":          {Limit: 1, After: map[string]any{"kind": "a"}, Order: nil},
		"after of a key of a type": {Limit: 1, After: map[string]any{"id": "1"}, Order: nil},
	} {
		_, err := translator.Page(scope, options)
		expectKind(t, name, err, lamassu.KindUsage)
	}

	unbound := lamassu.Filter{Op: "related", Fact: "opaque", Where: &lamassu.Filter{Op: "const", Value: true}}
	elsewhere := lamassu.Filter{
		Op: "visible", View: "folder.read", Via: []string{"parentId"}, Where: &lamassu.Filter{Op: "const", Value: true},
	}

	for name, scope := range map[string]lamassu.Scope{
		"an unknown resource":   {Resource: "nope"},
		"an unbound relation":   labScope(lamassu.Filter{Op: "and", Parts: []lamassu.Filter{unbound}}),
		"an unbound delegation": labScope(elsewhere),
	} {
		_, err := translator.Where(scope, lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: ""})
		expectKind(t, "where of "+name, err, lamassu.KindUsage)

		_, err = translator.Page(scope, lamassu.PageQueryOptions{Limit: 1, After: nil, Order: nil})
		expectKind(t, "page of "+name, err, lamassu.KindUsage)

		_, err = translator.Count(scope)
		expectKind(t, "count of "+name, err, lamassu.KindUsage)
	}

	unboundTranslator, err := lamassu.NewPostgresTranslator(policy, lamassu.PostgresBindings{})
	if err != nil {
		t.Fatal(err)
	}

	_, err = unboundTranslator.Count(scope)
	expectKind(t, "a resource without bindings", err, lamassu.KindUsage)
}

func TestPostgresQueryShape(t *testing.T) {
	t.Parallel()

	translator, err := lamassu.NewPostgresTranslator(emptyLabPolicy(t), labBindings(""))
	if err != nil {
		t.Fatal(err)
	}

	// A related filter whose junction reads the row is correlated, so an EXISTS, on a table of no schema
	correlated := labScope(lamassu.Filter{Op: "related", Fact: "grant", Where: &lamassu.Filter{
		Op: "and", Parts: []lamassu.Filter{
			{Op: "eq", Terms: []lamassu.Term{{Kind: "field", Name: "level"}, {Kind: "column", Name: "level"}}},
			{Op: "isNull", Terms: []lamassu.Term{{Kind: "field", Name: "until"}}},
		},
	}})

	query, err := translator.Where(correlated, lamassu.WhereOptions{Alias: "item_2", FirstParameter: 3, Shape: ""})
	if err != nil {
		t.Fatal(err)
	}

	if !strings.Contains(query.Text, `EXISTS (SELECT 1 FROM "access_grant" item_2_1 WHERE`) ||
		!strings.Contains(query.Text, "$3") || len(query.Strings) != len(query.Values)+1 {
		t.Errorf("a correlated relation, numbered from 3: %s", query.Text)
	}
}

// malformedScopes are scopes built by hand that no gate returns, by what is malformed, each with the path of the
// filter that is.
func malformedScopes() map[string]struct {
	scope lamassu.Scope
	path  string
} {
	always := &lamassu.Filter{Op: "const", Value: true}
	level := lamassu.Term{Kind: "column", Name: "level"}
	field := lamassu.Term{Kind: "field", Name: "level"}
	isNull := func(term lamassu.Term) lamassu.Filter {
		return lamassu.Filter{Op: "isNull", Terms: []lamassu.Term{term}}
	}
	grantWhere := func(where lamassu.Filter) lamassu.Filter {
		return lamassu.Filter{Op: "related", Fact: "grant", Where: &where}
	}
	parent := func(where *lamassu.Filter, via ...string) lamassu.Filter {
		return lamassu.Filter{Op: "visible", View: "item.base", Via: via, Where: where}
	}
	zeroFilter := labScope(*always)
	zeroFilter.Filter = lamassu.Filter{}

	return map[string]struct {
		scope lamassu.Scope
		path  string
	}{
		"a zero filter":                {zeroFilter, "Filter "},
		"an unknown op":                {labScope(lamassu.Filter{Op: "xor"}), "Branches[0] "},
		"a not without its part":       {labScope(lamassu.Filter{Op: "not"}), "Branches[0],"},
		"a not of two parts":           {labScope(lamassu.Filter{Op: "not", Parts: []lamassu.Filter{*always, *always}}), "Branches[0],"},
		"an and of no parts":           {labScope(lamassu.Filter{Op: "and"}), "Branches[0],"},
		"an isNull without its term":   {labScope(lamassu.Filter{Op: "isNull"}), "Branches[0],"},
		"an eq of one term":            {labScope(lamassu.Filter{Op: "eq", Terms: []lamassu.Term{level}}), "Branches[0],"},
		"a const with a part":          {labScope(lamassu.Filter{Op: "const", Parts: []lamassu.Filter{*always}}), "Branches[0],"},
		"a term of no kind":            {labScope(isNull(lamassu.Term{})), "Branches[0].Terms[0] "},
		"a field outside a related":    {labScope(isNull(field)), "Branches[0].Terms[0] "},
		"an element outside a related": {labScope(isNull(lamassu.Term{Kind: "element"})), "Branches[0].Terms[0] "},
		"a field in a delegation's where in a related": {
			labScope(grantWhere(parent(&lamassu.Filter{Op: "isNull", Terms: []lamassu.Term{field}}, "parentId"))),
			"Branches[0].Where.Where.Terms[0] ",
		},
		"a related without a where": {labScope(lamassu.Filter{Op: "related", Fact: "grant"}), "Branches[0],"},
		"an unrelated without a where": {
			labScope(lamassu.Filter{Op: "unrelated", Fact: "grant"}), "Branches[0],",
		},
		"a malformed related's where":  {labScope(grantWhere(lamassu.Filter{Op: "eq"})), "Branches[0].Where,"},
		"a delegation without a where": {labScope(parent(nil, "parentId")), "Branches[0],"},
		"a delegation of no via":       {labScope(parent(always)), "Branches[0],"},
		"a delegation of two vias":     {labScope(parent(always, "parentId", "ownerId")), "Branches[0],"},
		"a malformed part": {
			labScope(lamassu.Filter{Op: "or", Parts: []lamassu.Filter{*always, {Op: "not"}}}), "Branches[0].Parts[1],",
		},
	}
}

// translateAll writes a scope each way the translator can, returning each one's error by name.
func translateAll(translator *lamassu.PostgresTranslator, scope lamassu.Scope) map[string]error {
	_, where := translator.Where(scope, lamassu.WhereOptions{Alias: "", FirstParameter: 0, Shape: ""})
	_, page := translator.Page(scope, lamassu.PageQueryOptions{Limit: 1, After: nil, Order: nil})
	_, count := translator.Count(scope)

	return map[string]error{"where": where, "page": page, "count": count}
}

// TestPostgresMalformedScopes hands the translator scopes built by hand that no gate returns: each is a usage error
// naming the malformed filter, never a panic.
func TestPostgresMalformedScopes(t *testing.T) {
	t.Parallel()

	translator, err := lamassu.NewPostgresTranslator(emptyLabPolicy(t), labBindings(""))
	if err != nil {
		t.Fatal(err)
	}

	for name, test := range malformedScopes() {
		for write, err := range translateAll(translator, test.scope) {
			expectKind(t, write+" of "+name, err, lamassu.KindUsage)

			if err != nil && !strings.Contains(err.Error(), "the scope's "+test.path) {
				t.Errorf("%s of %s doesn't name %q: %v", write, name, test.path, err)
			}
		}
	}
}

// TestMalformedFiltersDontMarshal writes filters built by hand whose fields don't match their op: each is a usage
// error saying what is malformed, as the translator says it, never a panic, also inside a scope.
func TestMalformedFiltersDontMarshal(t *testing.T) {
	t.Parallel()

	always := lamassu.Filter{Op: "const", Value: true}

	for name, test := range map[string]struct {
		filter  lamassu.Filter
		message string
	}{
		"a not without its part":     {lamassu.Filter{Op: "not"}, "the filter, of op not, has 0 parts and 0 terms"},
		"an isNull without its term": {lamassu.Filter{Op: "isNull"}, "the filter, of op isNull, has 0 parts and 0 terms"},
		"an eq of one term": {
			lamassu.Filter{Op: "eq", Terms: []lamassu.Term{{Kind: "column", Name: "level"}}},
			"the filter, of op eq, has 0 parts and 1 terms",
		},
		"an unknown op":             {lamassu.Filter{Op: "xor"}, `the filter has op "xor", which isn't a filter op`},
		"a related without a where": {lamassu.Filter{Op: "related", Fact: "grant"}, "the filter, of op related, has no Where"},
		"a malformed part": {
			lamassu.Filter{Op: "and", Parts: []lamassu.Filter{always, {Op: "not"}}},
			"the filter, of op not, has 0 parts and 0 terms",
		},
	} {
		for _, value := range []any{test.filter, labScope(test.filter)} {
			_, err := json.Marshal(value)
			if !errors.Is(err, lamassu.ErrUsage) || !strings.Contains(err.Error(), test.message) {
				t.Errorf("%s: %v", name, err)
			}
		}
	}
}
