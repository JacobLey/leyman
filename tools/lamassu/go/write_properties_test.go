package lamassu_test

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// The write properties, ported from the TypeScript implementation's: on the vectors' writes policy and the world its
// cases share, with random viewer facts, holds and shares.

func writeIDs() []string {
	return []string{"d1", "d2", "d3", "d4"}
}

func writeUsers() []string {
	return []string{"ada", "bob", "cy"}
}

// writeScopeIDs are every id a scope may list: the views and the write ops.
func writeScopeIDs() []string {
	return []string{
		"folder.envelope", "attachment.content", "document.envelope", "document.body", "document.create",
		"document.delete", "document.edit", "document.publish", "document.move", "document.handOff", "share.entry",
		"share.create", "share.delete", "share.regrant",
	}
}

type writeLab struct {
	policy   *lamassu.Policy
	document map[string]any
	world    world
}

// newWriteLab reads the writes policy, and the world most of its cases share.
func newWriteLab(t *testing.T) *writeLab {
	t.Helper()

	var file casesFile

	readVectors(t, "cases/writes.json", &file)

	counts := map[string]int{}
	for _, test := range file.Cases {
		counts[string(mustMarshal(test.World))]++
	}

	common := slices.MaxFunc(slices.Collect(maps.Keys(counts)), func(left, right string) int {
		return counts[left] - counts[right]
	})

	lab := &writeLab{policy: readPolicies(t)["writes"], document: readDocuments(t)["writes"], world: world{Facts: nil, Resources: nil}}
	if err := json.Unmarshal([]byte(common), &lab.world); err != nil {
		t.Fatal(err)
	}

	return lab
}

func (l *writeLab) gate(t *testing.T, principal lamassu.Principal, data world) *lamassu.Gate {
	t.Helper()

	run := &harness{log: []any{}, audit: []lamassu.AuditEntry{}}

	gate, err := lamassu.NewGate(t.Context(), l.policy, lamassu.GateOptions{
		Principal: principal, Now: time.UnixMilli(1000), Sources: run.sources(l.document, data), Audit: noAudit,
	})
	if err != nil {
		t.Fatal(err)
	}

	return gate
}

//nolint:ireturn // A pick is of the items' own type
func pickOne[T any](random *rand.Rand, items ...T) T {
	return items[random.IntN(len(items))]
}

// subsetOf is some of the items, in order, as JSON reads a list.
func subsetOf(random *rand.Rand, items ...string) []any {
	out := []any{}

	for _, item := range items {
		if random.IntN(2) == 0 {
			out = append(out, item)
		}
	}

	return out
}

func stringsIn(values []any) []string {
	out := make([]string, len(values))
	for index, value := range values {
		out[index], _ = value.(string)
	}

	return out
}

// writeScope is any ids, or all but a few, so that most scopes let something through.
func writeScope(random *rand.Rand) []string {
	ids := writeScopeIDs()
	if random.IntN(2) == 0 {
		return stringsIn(subsetOf(random, ids...))
	}

	dropped := random.Perm(len(ids))[:random.IntN(4)]
	kept := []string{}

	for index, id := range ids {
		if !slices.Contains(dropped, index) {
			kept = append(kept, id)
		}
	}

	return kept
}

func isWriteID(value any) bool {
	id, _ := value.(string)

	return slices.Contains(writeIDs(), id)
}

// randomWriteWorld is the writes world with random viewer facts, and a random hold and share on each document.
func randomWriteWorld(random *rand.Rand, base world) world {
	var out world

	_ = json.Unmarshal(mustMarshal(base), &out) // A deep copy

	out.Facts = map[string]any{
		"memberWorkspaces": subsetOf(random, "w1", "w2"), "adminOrgs": subsetOf(random, "acme", "other"),
		"suspended": random.IntN(2) == 0,
	}
	document := out.Resources["document"]

	for index, entry := range document.Facts["share"] {
		if isWriteID(entry.Key["id"]) {
			document.Facts["share"][index].Value = maybe(random, func() any {
				return map[string]any{
					"views":     subsetOf(random, "envelope", "body"),
					"expiresAt": maybe(random, func() any { return pickOne(random, 500.0, 1500.0) }),
				}
			})
		}
	}

	for index, entry := range document.Facts["legalHold"] {
		if isWriteID(entry.Key["id"]) {
			document.Facts["legalHold"][index].Value = random.IntN(2) == 0
		}
	}

	return out
}

func someViews(random *rand.Rand) []string {
	return pickOne(random, []string{"envelope"}, []string{"body"}, []string{"envelope", "body"})
}

// writeRequestOf is a request of each kind, on rows the world has (or a new one).
func writeRequestOf(random *rand.Rand) (string, lamassu.WriteRequest) {
	request := lamassu.WriteRequest{
		Op: "", Row: nil, Key: map[string]any{"id": pickOne(random, writeIDs()...)}, Patch: nil, Views: []string{},
		Optional: nil, OnConflict: nil,
	}
	folder := func() any { return pickOne[any](random, "f1", "f2", nil) }

	switch random.IntN(6) {
	case 0:
		request.Op, request.Key, request.Views = "create", nil, someViews(random)
		request.Row = map[string]any{
			"id": "d9", "orgId": "acme", "body": "Draft", "createdAt": 1000, "archivedAt": nil, "folderId": folder(),
			"workspaceId": pickOne(random, "w1", "w2"), "createdBy": pickOne(random, writeUsers()...),
			"status": pickOne(random, "draft", "published"), "title": pickOne(random, "Notes", "Plan"),
		}
	case 1:
		request.Op, request.Views = "edit", someViews(random)
		request.Patch = map[string]any{"title": pickOne(random, "Plan", "Roadmap")}
	case 2:
		request.Op, request.Patch = "publish", map[string]any{"status": pickOne(random, "draft", "published", "archived")}
	case 3:
		request.Op, request.Patch = pickOne(random, "move", "handOff"), map[string]any{"folderId": folder()}
	case 4:
		request.Op, request.Views = "delete", nil
	default:
		request.Op, request.Key = "upsert", nil
		request.Row = map[string]any{
			"documentId": pickOne(random, writeIDs()...), "grantee": pickOne(random, writeUsers()...),
			"grants": subsetOf(random, "envelope", "body"), "expiresAt": nil, "grantedBy": "ada",
		}
		request.OnConflict = &lamassu.OnConflict{
			Op: "regrant", Patch: map[string]any{"grants": subsetOf(random, "envelope", "body")},
		}

		return "share", request
	}

	return "document", request
}

// writeDecision is what a write decided, without the approval's identity: comparable across gates.
func writeDecision(decided lamassu.Authorized) string {
	if decided.Outcome != lamassu.WriteApproved {
		return string(decided.Outcome)
	}

	return string(mustMarshal(map[string]any{"op": decided.Approval.Op, "keys": decided.Approval.Keys}))
}

func authorized(t *testing.T, gate *lamassu.Gate, resource string, request lamassu.WriteRequest) lamassu.Authorized {
	t.Helper()

	decided, err := gate.Authorize(t.Context(), resource, request)
	if err != nil {
		t.Fatal(err)
	}

	return decided
}

// checkNarrower checks a principal acting for a user writes nothing the user couldn't, and only ops in its scope.
func checkNarrower(t *testing.T, seed uint64, principalOf func(user string, scope []string) lamassu.Principal) {
	t.Helper()

	lab := newWriteLab(t)
	random := rand.New(rand.NewPCG(seed, 4)) //nolint:gosec // Seeded, so every run draws the same
	approved := 0

	for range 100 {
		data, user, scope := randomWriteWorld(random, lab.world), pickOne(random, writeUsers()...), writeScope(random)
		resource, request := writeRequestOf(random)

		narrower := authorized(t, lab.gate(t, principalOf(user, scope), data), resource, request)
		if narrower.Outcome != lamassu.WriteApproved {
			continue
		}

		approved++

		own := authorized(t, lab.gate(t, lamassu.User{ID: user}, data), resource, request)
		if writeDecision(own) != writeDecision(narrower) {
			t.Errorf("%v on %s: %s approved what %s's own rights decide as %s", request, resource,
				writeDecision(narrower), user, writeDecision(own))
		}

		if opID := resource + "." + narrower.Approval.Op; !slices.Contains(scope, opID) {
			t.Errorf("%v on %s: approved %s, which the scope %v doesn't list", request, resource, opID, scope)
		}
	}

	if approved == 0 {
		t.Error("no draw was approved, so the property checked nothing")
	}
}

func TestDelegatedWrites(t *testing.T) {
	t.Parallel()

	checkNarrower(t, 20261401, func(user string, scope []string) lamassu.Principal {
		return lamassu.Delegated{User: user, Agent: "assistant", Scope: scope}
	})
}

func TestServiceWrites(t *testing.T) {
	t.Parallel()

	checkNarrower(t, 20261402, func(user string, scope []string) lamassu.Principal {
		return lamassu.Service{Name: "importer", About: user, Scope: scope}
	})
}

func TestFullScopeWrites(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	random := rand.New(rand.NewPCG(20261403, 4)) //nolint:gosec // Seeded, so every run draws the same

	for range 200 {
		data, user := randomWriteWorld(random, lab.world), pickOne(random, writeUsers()...)
		resource, request := writeRequestOf(random)
		own := writeDecision(authorized(t, lab.gate(t, lamassu.User{ID: user}, data), resource, request))

		for _, principal := range []lamassu.Principal{
			lamassu.Delegated{User: user, Agent: "assistant", Scope: writeScopeIDs()},
			lamassu.Service{Name: "importer", About: user, Scope: writeScopeIDs()},
		} {
			if got := writeDecision(authorized(t, lab.gate(t, principal, data), resource, request)); got != own {
				t.Errorf("%v on %s: %v decided %s, its user %s", request, resource, principal, got, own)
			}
		}
	}
}

// approvable is a request ada's own rights approve in the writes world, and the row it writes.
func approvable(random *rand.Rand, lab *writeLab) (lamassu.WriteRequest, map[string]any) {
	text := func() any {
		return string([]rune("a~é😀 ")[:random.IntN(4)])
	}
	request := lamassu.WriteRequest{
		Op: "", Row: nil, Key: map[string]any{"id": "d1"}, Patch: nil, Views: []string{}, Optional: nil,
		OnConflict: nil,
	}
	firstRow := lab.world.Resources["document"].Rows[0]

	switch random.IntN(3) {
	case 0:
		request.Op = "edit"
		request.Patch = map[string]any{
			"title": text(), "body": text(), "archivedAt": maybe(random, func() any { return int64(random.IntN(3001)) }),
		}
		written := maps.Clone(firstRow)
		maps.Copy(written, request.Patch)

		return request, written
	case 1:
		request.Op, request.Key = "create", nil
		request.Row = map[string]any{
			"title": text(), "id": "d9", "folderId": "f1", "workspaceId": "w1", "orgId": "acme", "body": "Draft",
			"createdBy": "ada", "createdAt": int64(1000), "archivedAt": nil, "status": "draft",
		}

		return request, request.Row
	default:
		request.Op, request.Views = "delete", nil

		return request, firstRow
	}
}

// otherValue is another value of a column's type: a string grows, a timestamp moves, a null becomes one.
func otherValue(value any) any {
	switch typed := value.(type) {
	case string:
		return typed + "~"
	case float64:
		return typed + 1
	case int64:
		return typed + 1
	default:
		return int64(0)
	}
}

func TestApprovalOnlyAppliesAsChecked(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	random := rand.New(rand.NewPCG(20261404, 4)) //nolint:gosec // Seeded, so every run draws the same
	columns := []string{
		"id", "folderId", "workspaceId", "orgId", "title", "body", "createdBy", "createdAt", "archivedAt", "status",
	}

	for range 300 {
		request, written := approvable(random, lab)
		column := pickOne(random, columns...)
		gate := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)

		decided := authorized(t, gate, "document", request)
		if decided.Outcome != lamassu.WriteApproved {
			t.Fatalf("%v: want approved, got %s", request, mustMarshal(decided))
		}

		changed := maps.Clone(written)
		changed[column] = otherValue(written[column])

		_, err := gate.Apply(t.Context(), decided.Approval, func(context.Context, lamassu.ApplierInput) (
			[]map[string]any, error,
		) {
			return []map[string]any{changed}, nil
		})

		var applyErr *lamassu.Error
		if !errors.As(err, &applyErr) || applyErr.Kind != lamassu.KindApply ||
			!strings.Contains(applyErr.Message, ": "+column+" ") {
			t.Errorf("%v writing %s otherwise: want an apply error naming it, got %v", request, column, err)
		}
	}
}

func TestApprovalAppliesOnce(t *testing.T) {
	t.Parallel()

	lab := newWriteLab(t)
	random := rand.New(rand.NewPCG(20261405, 4)) //nolint:gosec // Seeded, so every run draws the same

	for range 200 {
		request, written := approvable(random, lab)
		gate := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)
		other := lab.gate(t, lamassu.User{ID: "ada"}, lab.world)
		approval := authorized(t, gate, "document", request).Approval
		applier := func(context.Context, lamassu.ApplierInput) ([]map[string]any, error) {
			return []map[string]any{written}, nil
		}

		_, err := other.Apply(t.Context(), approval, applier)
		expectMessage(t, "another gate's approval", err, lamassu.KindUsage, "needs an approval")

		applied, err := gate.Apply(t.Context(), approval, applier)
		if err != nil {
			t.Fatal(err)
		}

		sameJSON(t, "applied", applied, json.RawMessage(`{"outcome":"ok","after":null}`))

		_, err = gate.Apply(t.Context(), approval, applier)
		expectMessage(t, "applying twice", err, lamassu.KindUsage, "spent")
	}
}

func expectMessage(t *testing.T, label string, err error, kind lamassu.Kind, part string) {
	t.Helper()

	var gateErr *lamassu.Error
	if !errors.As(err, &gateErr) || gateErr.Kind != kind || !strings.Contains(gateErr.Message, part) {
		t.Errorf("%s: want a %s error saying %q, got %v", label, kind, part, err)
	}
}
