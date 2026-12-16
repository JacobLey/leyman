package lamassutest_test

import (
	"context"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
	"github.com/JacobLey/leyman/tools/lamassu/go/lamassutest"
)

// answering is a loader answering each key from a table of its id, leaving a key not in it unanswered.
func answering(values map[string]any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))

		for index, key := range keys {
			if value, ok := values[fmt.Sprint(key["id"])]; ok {
				answers[index] = lamassu.AnswerOf(value)
			}
		}

		return answers, nil
	}
}

func relationCheck(t *testing.T, fact string, relationType lamassutest.RelationType) lamassutest.RelationCheck {
	t.Helper()

	return lamassutest.RelationCheck{
		Policy: testPolicy(t), Resource: "item", Fact: fact, Type: relationType, Load: answering(nil), Relation: nil,
		Keys: nil, Subject: nil, Now: 0,
	}
}

func labelsHeading(fact string) string {
	return "The loader of item." + fact + " disagrees with its relation"
}

func TestCheckRelationReadsASetFromItsRows(t *testing.T) {
	t.Parallel()

	random := newRandom(20261220)

	for range 40 {
		// Elements of keys 1 to 4, some repeated, read by a loader that answers them in another order
		relation := make([]lamassutest.RelationRow, random.IntN(10))
		elements := map[string][]string{}

		for index := range relation {
			id := 1 + random.IntN(4)
			element := []string{"a", "b", "c"}[random.IntN(3)]
			relation[index] = lamassutest.RelationRow{
				Key: map[string]any{"id": int64(id)}, Subject: nil, Element: element, Fields: nil,
			}
			elements[strconv.Itoa(id)] = append(elements[strconv.Itoa(id)], element)
		}

		values := map[string]any{}

		for id := range 5 {
			answer := append([]string{}, elements[strconv.Itoa(id)]...)
			slices.Reverse(answer)
			values[strconv.Itoa(id)] = append(answer, answer...)
		}

		check := relationCheck(t, "labels", lamassutest.SetRelation)
		check.Load = answering(values)
		check.Relation = relation
		check.Keys = []map[string]any{{"id": int64(0)}, {"id": int64(1)}, {"id": int64(2)}, {"id": int64(3)}}
		expectHolds(t, lamassutest.CheckRelation(t.Context(), check))

		// A loader that drops an element of a key, every time it appears, is wrong for that key
		changed := strconv.Itoa(1 + random.IntN(3))
		if len(elements[changed]) == 0 {
			continue
		}

		dropped := elements[changed][0]
		values[changed] = slices.DeleteFunc(slices.Clone(elements[changed]), func(element string) bool {
			return element == dropped
		})
		check.Load = answering(values)

		holds := slices.Clone(elements[changed])
		got, _ := values[changed].([]string)

		expectFailures(t, lamassutest.CheckRelation(t.Context(), check), labelsHeading("labels"), []string{
			fmt.Sprintf(`{"id":%s}: the loader answered %s, and the relation holds %s`, changed, jsonList(got),
				jsonList(holds)),
		})
	}
}

// keyRow is a relation row of a boolean fact: only its key.
func keyRow(key map[string]any) lamassutest.RelationRow {
	return lamassutest.RelationRow{Key: key, Subject: nil, Element: nil, Fields: nil}
}

func jsonList(items []string) string {
	quoted := make([]string, len(items))
	for index, item := range items {
		quoted[index] = `"` + item + `"`
	}

	return "[" + strings.Join(quoted, ",") + "]"
}

func TestCheckRelationAsksForTheKeysOfItsRows(t *testing.T) {
	t.Parallel()

	// The keys of the relation's rows, each once, in order, and the context given
	check := relationCheck(t, "members", lamassutest.SetRelation)
	check.Relation = []lamassutest.RelationRow{
		{Key: map[string]any{"id": 2, "other": "cut"}, Subject: nil, Element: 10, Fields: nil},
		{Key: map[string]any{"id": 1}, Subject: nil, Element: 2, Fields: nil},
		{Key: map[string]any{"id": 2}, Subject: nil, Element: 2.0, Fields: nil},
	}
	check.Subject, check.Now = int64(7), 5
	check.Load = func(_ context.Context, loader lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		if loader.Subject != int64(7) || loader.Now != 5 || fmt.Sprint(keys) != "[map[id:2] map[id:1]]" {
			t.Fatalf("unexpected call %+v %v", loader, keys)
		}

		return []lamassu.Answer{lamassu.AnswerOf([]int64{2, 10}), lamassu.AnswerOf([]int64{2})}, nil
	}
	expectHolds(t, lamassutest.CheckRelation(t.Context(), check))

	check.Load = func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
		return []lamassu.Answer{lamassu.AnswerOf([]int64{2, 10})}, nil
	}
	expectFailures(t, lamassutest.CheckRelation(t.Context(), check), labelsHeading("members"),
		[]string{"answered 1 keys, and was asked 2"})

	check.Load = func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
		return []lamassu.Answer{{Value: nil, Answered: false}, lamassu.AnswerOf(func() {})}, nil
	}
	expectFailures(t, lamassutest.CheckRelation(t.Context(), check), labelsHeading("members"), []string{
		`{"id":2}: the loader didn't answer it`, `{"id":1}: the loader answered func(), which isn't a value`,
	})

	check.Load = func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
		return nil, errTest
	}
	expectError(t, lamassutest.CheckRelation(t.Context(), check), errTest)
}

func TestCheckRelationReadsOneRecordOrBoolean(t *testing.T) {
	t.Parallel()

	grant := relationCheck(t, "grant", lamassutest.RecordRelation)
	grant.Relation = []lamassutest.RelationRow{
		{Key: map[string]any{"id": 1}, Subject: 7, Fields: map[string]any{"level": 1}, Element: nil},
		{Key: map[string]any{"id": 2}, Subject: 8, Fields: map[string]any{"level": 2}, Element: nil},
		{Key: map[string]any{"id": 3}, Subject: 7, Fields: nil, Element: nil},
	}
	grant.Subject = int64(7)
	grant.Load = answering(map[string]any{"1": map[string]int64{"level": 1}, "2": nil, "3": nil})
	expectHolds(t, lamassutest.CheckRelation(t.Context(), grant))

	// A record reads at most one row, and a key with a null column, or no subject, matches none
	grant.Relation = append(grant.Relation,
		lamassutest.RelationRow{Key: map[string]any{"id": 1}, Subject: 7, Fields: map[string]any{"level": 2}, Element: nil},
		lamassutest.RelationRow{Key: map[string]any{"id": nil}, Subject: 7, Fields: map[string]any{"level": 1}, Element: nil},
	)
	grant.Keys = []map[string]any{{"id": 1}, {"id": nil}, {"id": 2}}
	grant.Load = answering(map[string]any{"1": nil, "<nil>": nil, "2": map[string]any{"level": 2}})
	expectFailures(t, lamassutest.CheckRelation(t.Context(), grant), labelsHeading("grant"), []string{
		`{"id":1}: 2 rows, where a record fact reads at most one`,
		`{"id":2}: the loader answered {"level":2}, and the relation holds null`,
	})

	grant.Subject = nil
	grant.Load = answering(map[string]any{"1": nil, "<nil>": nil, "2": nil})
	expectHolds(t, lamassutest.CheckRelation(t.Context(), grant))

	// So does a boolean: the scope reads its relation as one row, as it reads a record's
	pinned := relationCheck(t, "pinned", lamassutest.BooleanRelation)
	pinned.Relation = []lamassutest.RelationRow{keyRow(map[string]any{"id": 1})}
	pinned.Keys = []map[string]any{{"id": 1, "kind": "ignored"}, {"id": 2}}
	pinned.Load = answering(map[string]any{"1": true, "2": false})
	expectHolds(t, lamassutest.CheckRelation(t.Context(), pinned))

	pinned.Relation = append(pinned.Relation, keyRow(map[string]any{"id": 1}))
	expectFailures(t, lamassutest.CheckRelation(t.Context(), pinned), labelsHeading("pinned"),
		[]string{`{"id":1}: 2 rows, where a boolean fact reads at most one`})
}

func TestCheckRelationJoinsTheColumnsOfACompositeKey(t *testing.T) {
	t.Parallel()

	// tagged is keyed by a nullable column; flagged is read only by a write rule
	for _, fact := range []string{"tagged", "flagged"} {
		column := map[string]string{"tagged": "ownerId", "flagged": "id"}[fact]
		check := lamassutest.RelationCheck{
			Policy: testPolicy(t), Resource: "part", Fact: fact, Type: lamassutest.BooleanRelation,
			Load: func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
				return []lamassu.Answer{lamassu.AnswerOf(false), lamassu.AnswerOf(false)}, nil
			},
			Relation: []lamassutest.RelationRow{
				keyRow(map[string]any{"ws": 1, column: 2}), keyRow(map[string]any{"ws": 1, column: nil}),
			},
			Keys: nil, Subject: nil, Now: 0,
		}
		expectFailures(t, lamassutest.CheckRelation(t.Context(), check), "The loader of part."+fact+
			" disagrees with its relation", []string{
			fmt.Sprintf(`{"%s":2,"ws":1}: the loader answered false, and the relation holds true`, column),
		})
	}
}

func TestCheckRelationRefusesWhatItCantUse(t *testing.T) {
	t.Parallel()

	for label, change := range map[string]func(*lamassutest.RelationCheck){
		"no policy":           func(check *lamassutest.RelationCheck) { check.Policy = nil },
		"no loader":           func(check *lamassutest.RelationCheck) { check.Load = nil },
		"no type":             func(check *lamassutest.RelationCheck) { check.Type = "" },
		"an unknown resource": func(check *lamassutest.RelationCheck) { check.Resource = "nope" },
		"an unknown fact":     func(check *lamassutest.RelationCheck) { check.Fact = "nope" },
		"an opaque fact":      func(check *lamassutest.RelationCheck) { check.Fact = "opaque" },
		"a viewer fact":       func(check *lamassutest.RelationCheck) { check.Fact = "kinds" },
	} {
		t.Run(label, func(t *testing.T) {
			t.Parallel()

			check := relationCheck(t, "labels", lamassutest.SetRelation)
			change(&check)
			expectError(t, lamassutest.CheckRelation(t.Context(), check), lamassu.ErrUsage)
		})
	}
}
