package lamassu_test

import (
	"context"
	"encoding/json"
	"reflect"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// notesGate is a gate on the README's notes policy for ada, loading notes through load.
func notesGate(t *testing.T, load lamassu.BatchLoader) *lamassu.Gate {
	t.Helper()

	policy, err := lamassu.DefinePolicy(notesPolicy(), nil)
	if err != nil {
		t.Fatal(err)
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(0), Audit: noAudit, Sources: lamassu.Sources{
			Facts: nil, Resources: map[string]lamassu.ResourceSources{"note": {Load: load, Facts: nil}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

func storedNotes() map[string]map[string]any {
	return map[string]map[string]any{
		"n1": {"id": "n1", "owner": "ada", "title": "mine", "body": nil},
		"n2": {"id": "n2", "owner": "ada", "title": "also mine", "body": nil},
	}
}

func notesLoader(stored map[string]map[string]any) lamassu.BatchLoader {
	return func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))
		for index, key := range keys {
			id, _ := key["id"].(string)
			answers[index] = lamassu.AnswerOf(stored[id])
		}

		return answers, nil
	}
}

// appliedKey applies an approval with an applier that returns each row as it was, and returns the key it was told to
// write.
func appliedKey(t *testing.T, gate *lamassu.Gate, approval *lamassu.Approval) any {
	t.Helper()

	var key any

	_, err := gate.Apply(t.Context(), approval, func(_ context.Context, write lamassu.ApplierInput) (
		[]map[string]any, error,
	) {
		key = write.Rows[0].Key["id"]

		return []map[string]any{write.Rows[0].Before}, nil
	})
	if err != nil {
		t.Fatal(err)
	}

	return key
}

// TestKeysHandedOutAreCopies changes the keys an approval and a loader are handed: the gate applies the key it
// decided on all the same.
func TestKeysHandedOutAreCopies(t *testing.T) {
	t.Parallel()

	stored := storedNotes()
	remove := lamassu.WriteRequest{
		Op: "delete", Row: nil, Key: map[string]any{"id": "n1"}, Patch: nil, Views: nil, Optional: nil, OnConflict: nil,
	}

	gate := notesGate(t, notesLoader(stored))

	decided, err := gate.Authorize(t.Context(), "note", remove)
	if err != nil || decided.Approval == nil {
		t.Fatalf("authorizing: %v, %v", decided, err)
	}

	decided.Approval.Keys[0]["id"] = "n2"

	if key := appliedKey(t, gate, decided.Approval); key != "n1" {
		t.Errorf("a changed approval key reached the applier: %v", key)
	}

	inner := notesLoader(stored)
	gate = notesGate(t, func(ctx context.Context, loader lamassu.LoaderContext, keys []map[string]any) (
		[]lamassu.Answer, error,
	) {
		answers, err := inner(ctx, loader, keys)
		for _, key := range keys {
			key["id"] = "n2"
		}

		return answers, err
	})

	decided, err = gate.Authorize(t.Context(), "note", remove)
	if err != nil || decided.Approval == nil {
		t.Fatalf("authorizing: %v, %v", decided, err)
	}

	if key := appliedKey(t, gate, decided.Approval); key != "n1" || decided.Approval.Keys[0]["id"] != "n1" {
		t.Errorf("a loader's change to its keys reached the approval: %v, %v", key, decided.Approval.Keys)
	}
}

// TestANilMapIsNoRow answers a key with a nil map, which is no row, as nil is.
func TestANilMapIsNoRow(t *testing.T) {
	t.Parallel()

	gate := notesGate(t, func(context.Context, lamassu.LoaderContext, []map[string]any) ([]lamassu.Answer, error) {
		return []lamassu.Answer{lamassu.AnswerOf(map[string]any(nil))}, nil
	})

	read, err := gate.Read(t.Context(), "note", map[string]any{"id": "n1"}, lamassu.Views{
		Required: []string{"card"}, Optional: nil,
	})
	if err != nil || read.Found {
		t.Errorf("a nil map read as %v, %v", read, err)
	}
}

// changeAll changes every string a value holds in its slices, maps and structs, in place.
func changeAll(value reflect.Value) {
	kind := value.Kind()

	switch {
	case kind == reflect.String:
		value.SetString("changed")
	case kind == reflect.Pointer && !value.IsNil():
		changeAll(value.Elem())
	case kind == reflect.Struct:
		for index := range value.NumField() {
			changeAll(value.Field(index))
		}
	case kind == reflect.Slice:
		for index := range value.Len() {
			changeAll(value.Index(index))
		}
	case kind == reflect.Map:
		changeEntries(value)
	}
}

// changeEntries is changeAll for a map, whose values can't be changed in place.
func changeEntries(value reflect.Value) {
	for _, key := range value.MapKeys() {
		held := reflect.New(value.Type().Elem()).Elem()
		held.Set(value.MapIndex(key))
		changeAll(held)
		value.SetMapIndex(key, held)
	}
}

// TestADescriptionIsTheCallersOwn changes everything a policy's description holds: the policy describes itself, and
// decides, as before.
func TestADescriptionIsTheCallersOwn(t *testing.T) {
	t.Parallel()

	for name, policy := range map[string]*lamassu.Policy{
		"reads": labPolicyOf(t), "writes": mustDefine(t, notesPolicy()),
	} {
		description := policy.Describe()

		before, err := json.Marshal(description)
		if err != nil {
			t.Fatal(err)
		}

		changeAll(reflect.ValueOf(&description).Elem())

		after, err := json.Marshal(policy.Describe())
		if err != nil {
			t.Fatal(err)
		}

		if string(after) != string(before) {
			t.Errorf("%s: a changed description changed the policy's:\n%s\n%s", name, before, after)
		}
	}
}
