package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The write contracts the vectors don't reach: requests Go can't shape like JSON, and loaders, sinks and appliers that
// fail.

func newDocument() map[string]any {
	return map[string]any{
		"id": "d9", "folderId": "f1", "workspaceId": "w1", "orgId": "acme", "title": "Notes", "body": "Draft",
		"createdBy": "ada", "createdAt": int64(1000), "archivedAt": nil, "status": "draft",
	}
}

func createRequest(row map[string]any) lamassu.WriteRequest {
	return lamassu.WriteRequest{
		Op: "create", Row: row, Key: nil, Patch: nil, Views: []string{}, Optional: nil, OnConflict: nil,
	}
}

func updateRequest(op string, key, patch map[string]any) lamassu.WriteRequest {
	return lamassu.WriteRequest{
		Op: op, Row: nil, Key: key, Patch: patch, Views: []string{}, Optional: nil, OnConflict: nil,
	}
}

func upsertRequest(row map[string]any, onConflict *lamassu.OnConflict) lamassu.WriteRequest {
	return lamassu.WriteRequest{
		Op: "upsert", Row: row, Key: nil, Patch: nil, Views: []string{}, Optional: nil, OnConflict: onConflict,
	}
}

func shareRow() map[string]any {
	return map[string]any{
		"documentId": "d1", "grantee": "bob", "grants": []any{}, "expiresAt": nil, "grantedBy": "ada",
	}
}

func manyRequest(op string, rows, keys []map[string]any, mode lamassu.WriteMode) lamassu.WriteManyRequest {
	return lamassu.WriteManyRequest{
		Op: op, Rows: rows, Keys: keys, Patch: nil, Views: []string{}, Optional: nil, Mode: mode,
	}
}

func TestWriteRequests(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	missing := newDocument()
	delete(missing, "title")

	noViews := createRequest(newDocument())
	noViews.Views = nil
	optionalOnly := createRequest(newDocument())
	optionalOnly.Optional = []string{"body"}
	keyed := upsertRequest(shareRow(), &lamassu.OnConflict{Op: "regrant", Patch: map[string]any{}})
	keyed.Key = map[string]any{"documentId": "d1"}
	upsertNoViews := upsertRequest(shareRow(), &lamassu.OnConflict{Op: "regrant", Patch: map[string]any{}})
	upsertNoViews.Views = nil

	for label, test := range map[string]struct {
		resource string
		request  lamassu.WriteRequest
		message  string
	}{
		"an op the resource lacks":     {"document", updateRequest("nope", nil, nil), "no write op"},
		"a create without views":       {"document", noViews, "needs Views"},
		"optional views alone":         {"document", optionalOnly, "need a required view"},
		"a create without a row":       {"document", createRequest(nil), "must be an object"},
		"an update without a patch":    {"document", updateRequest("edit", map[string]any{"id": "d1"}, nil), "needs Patch"},
		"an upsert with a key":         {"share", keyed, `not "key"`},
		"an upsert without onConflict": {"share", upsertRequest(shareRow(), nil), "needs OnConflict"},
		"an upsert of an unknown op": {
			"share", upsertRequest(shareRow(), &lamassu.OnConflict{Op: "nope", Patch: nil}), "no write op",
		},
		"an upsert without views": {"share", upsertNoViews, "needs Views"},
		"an upsert without a row": {
			"share", upsertRequest(nil, &lamassu.OnConflict{Op: "regrant", Patch: map[string]any{}}), "must be an object",
		},
		"an upsert without a patch": {
			"share", upsertRequest(shareRow(), &lamassu.OnConflict{Op: "regrant", Patch: nil}), "needs Patch",
		},
	} {
		_, err := lab.gate(t, lamassu.User{ID: "ada"}, lab.world).Authorize(t.Context(), test.resource, test.request)
		expectMessage(t, label, err, lamassu.KindUsage, test.message)
	}

	for label, test := range map[string]struct {
		request lamassu.WriteRequest
		column  string
		message string
	}{
		"a missing column": {createRequest(missing), "title", "is missing: a new row holds every column"},
		"a patch of no column": {
			updateRequest("edit", map[string]any{"id": "d1"}, map[string]any{"colour": "red"}), "colour",
			"isn't a column of document",
		},
	} {
		decided := authorized(t, lab.gate(t, lamassu.User{ID: "ada"}, lab.world), "document", test.request)
		if decided.Outcome != lamassu.WriteInvalid || decided.Column != test.column || decided.Message != test.message {
			t.Errorf("%s: got %+v", label, decided)
		}
	}
}

func TestWriteManyRequests(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)

	for label, test := range map[string]struct {
		request lamassu.WriteManyRequest
		message string
	}{
		"no mode":                  {manyRequest("edit", nil, []map[string]any{}, ""), "needs Mode"},
		"an op the resource lacks": {manyRequest("nope", nil, nil, lamassu.WriteAllOrNothing), "no write op"},
		"creates without rows":     {manyRequest("create", nil, nil, lamassu.WriteAllOrNothing), "Rows must be a list"},
		"edits without keys":       {manyRequest("edit", nil, nil, lamassu.WriteAllOrNothing), "Keys must be a list"},
	} {
		_, err := lab.gate(t, lamassu.User{ID: "ada"}, lab.world).AuthorizeMany(t.Context(), "document", test.request)
		expectMessage(t, label, err, lamassu.KindUsage, test.message)
	}
}

func TestWritesOfNoWrites(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	gate := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)

	_, err := gate.AuthorizeMany(t.Context(), "folder", manyRequest("delete", nil, nil, lamassu.WriteAllOrNothing))
	expectMessage(t, "a resource without writes", err, lamassu.KindUsage, "declares no writes")
}

// A set column changed to another set of the same size is a change: the group that holds it runs.
func TestSetChanges(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	key := map[string]any{"documentId": "d1", "grantee": "bob"}

	for grants, want := range map[string]string{`["envelope"]`: "", `["body"]`: "access"} {
		var patch []any

		_ = json.Unmarshal([]byte(grants), &patch)

		gate := lab.gate(t, lamassu.User{ID: "bob"}, lab.world)
		decided := authorized(t, gate, "share", updateRequest("regrant", key, map[string]any{"grants": patch}))

		got := ""

		for _, verdict := range decided.Verdicts {
			if verdict.Check == "group:access" {
				got = "access"
			}
		}

		if got != want {
			t.Errorf("regranting %s: want the access group %q to deny, got %s", grants, want, mustMarshal(decided))
		}
	}
}

// failingLoader is a loader of rows, or of a row fact, that returns errApp.
func failingLoader[A any](context.Context, lamassu.LoaderContext, []map[string]any) ([]A, error) {
	return nil, errApp
}

// failingSources are the writes world's sources, whose loader of a fact, or of a resource's rows, fails.
func failingSources(lab *writeLab, resource, fact string) lamassu.Sources {
	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}
	sources := run.sources(lab.document, lab.world)

	switch {
	case resource == "":
		sources.Facts[fact] = func(context.Context, lamassu.LoaderContext) (any, error) { return nil, errApp }
	case fact == "":
		source := sources.Resources[resource]
		source.Load = failingLoader[map[string]any]
		sources.Resources[resource] = source
	default:
		sources.Resources[resource].Facts[fact] = failingLoader[lamassu.Answer]
	}

	return sources
}

func TestWriteLoadFailures(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	edit := updateRequest("edit", map[string]any{"id": "d1"}, map[string]any{"title": "Plan"})
	regrant := &lamassu.OnConflict{Op: "regrant", Patch: map[string]any{"grants": []any{"body"}}}

	for label, test := range map[string]struct {
		resource, failing, fact string
		target                  string
		request                 lamassu.WriteRequest
	}{
		"a create's fact":             {"", "", "memberWorkspaces", "document", createRequest(newDocument())},
		"the target's fact":           {"", "", "suspended", "document", edit},
		"a rule set's fact":           {"document", "document", "legalHold", "document", edit},
		"the row":                     {"document", "document", "", "document", edit},
		"an upsert's reference":       {"document", "document", "", "share", upsertRequest(shareRow(), regrant)},
		"an upsert's row":             {"share", "share", "", "share", upsertRequest(shareRow(), regrant)},
		"an upsert's update rule set": {"document", "document", "legalHold", "share", upsertRequest(shareRow(), regrant)},
	} {
		gate, err := lamassu.NewGate(t.Context(), lab.policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: failingSources(lab, test.failing, test.fact),
			Audit: noAudit,
		})
		if err != nil {
			t.Fatal(err)
		}

		if _, err := gate.Authorize(t.Context(), test.target, test.request); !errors.Is(err, errApp) {
			t.Errorf("%s: want the loader's error, got %v", label, err)
		}
	}

	gate, err := lamassu.NewGate(t.Context(), lab.policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: failingSources(lab, "", "memberWorkspaces"),
		Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	many := manyRequest("create", []map[string]any{newDocument()}, nil, lamassu.WriteAllOrNothing)
	if _, err := gate.AuthorizeMany(t.Context(), "document", many); !errors.Is(err, errApp) {
		t.Errorf("many: want the loader's error, got %v", err)
	}
}

func TestWriteLoadedRows(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}
	sources := run.sources(lab.document, lab.world)
	source := sources.Resources["document"]
	source.Load = rowsOf(map[string]any{"id": "d1", "title": 7})
	sources.Resources["document"] = source

	gate, err := lamassu.NewGate(t.Context(), lab.policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: sources, Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	remove := updateRequest("delete", map[string]any{"id": "d1"}, nil)
	remove.Views = nil
	_, err = gate.Authorize(t.Context(), "document", remove)
	expectKind(t, "a loaded row of the wrong shape", err, lamassu.KindLoader)
}

const codeWritePolicy = `{
	"lamassu": "0.3", "subject": "string", "facts": [],
	"resources": {
		"note": {
			"key": ["id"], "columns": {"id": "string", "owner": "string"}, "immutable": ["owner"], "facts": [],
			"code": [{"name": "approved", "columns": ["owner"], "facts": []}],
			"views": {"all": {"columns": ["id", "owner"], "allow": [{"name": "anyone", "condition": {"const": true}}],
				"deny": [], "boundary": []}},
			"writes": {
				"target": "all",
				"create": {"rules": {"allow": [{"name": "approved", "condition": {"code": "approved"}}], "deny": []},
					"after": {"keepsVisible": "all"}},
				"update": {"allow": [], "deny": []},
				"delete": {"allow": [], "deny": []},
				"references": {}, "groups": {}, "ops": {}
			}
		}
	}
}`

// A write audits its code rules however it ends, and a sink that refuses fails the write.
func TestWriteCodeAudit(t *testing.T) {
	t.Parallel()

	policy, err := lamassu.ParsePolicy([]byte(codeWritePolicy), lamassu.CodeRules{"note": {
		"approved": func(map[string]any, map[string]any, lamassu.RuleContext) (bool, error) { return true, nil },
	}})
	if err != nil {
		t.Fatal(err)
	}

	gate, err := lamassu.NewGate(t.Context(), policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: lamassu.Sources{Facts: nil, Resources: nil},
		Audit: func(context.Context, lamassu.AuditEntry) error { return errApp },
	})
	if err != nil {
		t.Fatal(err)
	}

	request := createRequest(map[string]any{"id": "n1", "owner": "ada"})
	if _, err := gate.Authorize(t.Context(), "note", request); !errors.Is(err, errApp) {
		t.Errorf("want the sink's error, got %v", err)
	}
}

func TestApplyContract(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	approve := func() (*lamassu.Gate, *lamassu.Approval) {
		gate := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)

		return gate, authorized(t, gate, "document", createRequest(newDocument())).Approval
	}

	gate, approval := approve()
	_, err := gate.Apply(t.Context(), approval, nil)
	expectMessage(t, "no applier", err, lamassu.KindUsage, "needs an applier")

	gate, approval = approve()
	if _, err := gate.Apply(t.Context(), approval, func(context.Context, lamassu.ApplierInput) (
		[]map[string]any, error,
	) {
		return nil, errApp
	}); !errors.Is(err, errApp) {
		t.Errorf("a failing applier: want its error, got %v", err)
	}

	gate, approval = approve()
	wrong := newDocument()
	wrong["createdAt"] = "noon"
	_, err = gate.Apply(t.Context(), approval, func(context.Context, lamassu.ApplierInput) ([]map[string]any, error) {
		return []map[string]any{wrong}, nil
	})
	expectMessage(t, "a row of the wrong type", err, lamassu.KindApply, ": createdAt must be")

	if !errors.Is(err, lamassu.ErrApply) {
		t.Errorf("an apply error must match ErrApply: %v", err)
	}
}

func TestUnsafeRawWrite(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	write := func(context.Context) (int, error) { return 1, nil }

	_, err := lamassu.UnsafeRawWrite(t.Context(), lab.gate(t, lamassu.User{ID: "ada"}, lab.world), "nope", "fix", write)
	expectKind(t, "an unknown resource", err, lamassu.KindUsage)

	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}

	gate, err := lamassu.NewGate(t.Context(), lab.policy, lamassu.GateOptions{
		Principal: lamassu.User{ID: "ada"}, Now: time.UnixMilli(1000), Sources: run.sources(lab.document, lab.world),
		Audit: func(context.Context, lamassu.AuditEntry) error { return errApp },
	})
	if err != nil {
		t.Fatal(err)
	}

	called := false
	if _, err := lamassu.UnsafeRawWrite(t.Context(), gate, "document", "fix", func(context.Context) (int, error) {
		called = true

		return 1, nil
	}); !errors.Is(err, errApp) || called {
		t.Errorf("a refusing sink: want its error and no write, got %v (written: %v)", err, called)
	}
}

func TestWriteMarshalling(t *testing.T) {
	t.Parallel()

	// One an app makes itself, for a test of its own, holds no written row
	made, err := json.Marshal(lamassu.Applied{Outcome: lamassu.AppliedOK, After: nil})
	if err != nil || string(made) != `{"after":null,"outcome":"ok"}` {
		t.Errorf("a hand-made outcome: %s, %v", made, err)
	}

	unwritable := []map[string]any{{"id": make(chan int)}}
	approval := &lamassu.Approval{Resource: "document", Op: "delete", Kind: "delete", Keys: unwritable}

	for label, value := range map[string]any{
		"an outcome": lamassu.Authorized{
			Outcome: lamassu.WriteApproved, Approval: approval, Verdicts: nil, Column: "", Message: "",
		},
		"an applier's input": lamassu.ApplierInput{
			Kind: "delete", Resource: "document", Op: "delete",
			Rows: []lamassu.ApplierRow{{Key: unwritable[0], Row: nil, Set: nil, Before: nil}},
		},
	} {
		if _, err := json.Marshal(value); err == nil {
			t.Errorf("%s of no JSON value can't be written", label)
		}
	}
}

// An applier's rows are its own: changing a set in place changes nothing the gate returns.
func TestApplierRowsAreCopies(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	gate := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)
	row := func() map[string]any {
		return map[string]any{
			"documentId": "d1", "grantee": "cy", "grants": []any{"envelope"}, "expiresAt": nil, "grantedBy": "ada",
		}
	}
	request := createRequest(row())
	request.Views = []string{"entry"}

	decided := authorized(t, gate, "share", request)
	if decided.Outcome != lamassu.WriteApproved {
		t.Fatalf("want approved, got %s", mustMarshal(decided))
	}

	applied, err := gate.Apply(t.Context(), decided.Approval, func(_ context.Context, write lamassu.ApplierInput) (
		[]map[string]any, error,
	) {
		written, _ := write.Rows[0].Row["grants"].([]any)
		written[0] = "body"

		return []map[string]any{row()}, nil
	})
	if err != nil {
		t.Fatal(err)
	}

	sameJSON(t, "after", applied, json.RawMessage(`{"outcome":"ok","after":{"documentId":"d1","grantee":"cy",`+
		`"grants":["envelope"],"expiresAt":null,"grantedBy":"ada","views":{}}}`))
}
