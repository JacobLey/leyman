package lamassu_test

import (
	"context"
	"fmt"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// notesPolicy is the README's example policy: notes their owner may see and retitle.
const notesPolicy = `{
	"lamassu": "0.1", "subject": "string", "facts": [],
	"resources": {
		"note": {
			"key": ["id"],
			"columns": {"id": "string", "owner": "string", "title": "string", "body": "string?"},
			"immutable": ["owner"], "facts": [], "code": [],
			"views": {
				"card": {
					"columns": ["id", "title"],
					"allow": [{"name": "owner", "condition": {"eq": [{"column": "owner"}, {"context": "subject"}]}}],
					"deny": [], "near": []
				}
			},
			"writes": {
				"target": "card", "references": {},
				"groups": {"text": {"columns": ["title", "body"], "rules": {
					"allow": [{"name": "owner", "condition": {"eq": [{"column": "owner"}, {"context": "subject"}]}}],
					"deny": []
				}}},
				"create": {"rules": {
					"allow": [{"name": "owner", "condition": {"eq": [{"column": "owner"}, {"context": "subject"}]}}],
					"deny": []
				}, "after": {"mustRead": "card"}},
				"update": {"allow": [{"name": "anyone", "condition": {"const": true}}], "deny": []},
				"delete": {"allow": [{"name": "owner", "condition": {"eq": [{"column": "owner"}, {"context": "subject"}]}}],
					"deny": []},
				"ops": {"retitle": {"groups": ["text"], "after": {"mustRead": "card"}}}
			}
		}
	}
}`

type Note struct {
	ID    string
	Owner string
	Title string
	Body  *string
}

type NoteKey struct {
	ID string
}

// NoteCard is a note as the card view shows it.
type NoteCard struct {
	ID    string
	Title string
}

// Retitle is the patch of the retitle op.
type Retitle struct {
	Title lamassu.Field[string]
}

// notesSources load notes by key: a database query in an app.
func notesSources(notes *lamassu.Table[Note, NoteKey], stored []Note) lamassu.Sources {
	load := func(_ context.Context, _ lamassu.LoaderContext, keys []map[string]any) ([]lamassu.Answer, error) {
		answers := make([]lamassu.Answer, len(keys))

		for index, key := range keys {
			answers[index] = lamassu.AnswerOf(nil)

			for _, row := range notes.Rows(stored) {
				if row["id"] == key["id"] {
					answers[index] = lamassu.AnswerOf(row)
				}
			}
		}

		return answers, nil
	}

	return lamassu.Sources{Facts: nil, Resources: map[string]lamassu.ResourceSources{
		"note": {Load: load, Facts: nil},
	}}
}

// Example_typed binds structs to the notes policy, filters rows with them, and makes a write.
func Example_typed() {
	ctx := context.Background()

	policy, err := lamassu.ParsePolicy([]byte(notesPolicy), lamassu.CodeRules{})
	if err != nil {
		panic(err)
	}

	// Bound once, at startup: a struct that doesn't fit the policy panics here
	notes := lamassu.MustBind[Note, NoteKey](policy, "note")
	cards := lamassu.MustProject[NoteCard](notes, "card")
	retitle := lamassu.MustOp[Retitle](notes, "retitle")

	stored := []Note{{ID: "n1", Owner: "ada", Title: "Groceries", Body: nil}, {ID: "n2", Owner: "bob", Title: "Taxes", Body: nil}}
	newGate := func() *lamassu.Gate {
		gate, err := lamassu.NewGate(ctx, policy, lamassu.GateOptions{
			Principal: lamassu.User{ID: "ada"}, Now: 1_700_000_000_000, Sources: notesSources(notes, stored),
			Audit: func(context.Context, lamassu.AuditEntry) error { return nil },
		})
		if err != nil {
			panic(err)
		}

		return gate
	}

	visible, err := cards.Filter(ctx, newGate(), stored)
	if err != nil {
		panic(err)
	}

	fmt.Println(visible.Visible, visible.DeniedCount)

	// A write spends its gate, so it gets one of its own
	gate := newGate()

	authorization, err := lamassu.Update(ctx, gate, retitle, cards, NoteKey{ID: "n1"},
		Retitle{Title: lamassu.To("Shopping")})
	if err != nil {
		panic(err)
	}

	written, err := authorization.Apply(ctx, gate, func(_ context.Context, write lamassu.TypedWrite[Note]) (
		[]*Note, error,
	) {
		// UPDATE note SET title = $1 WHERE the row is still as write.Rows[0].Before, in an app
		row := *write.Rows[0].Before
		row.Title = "Shopping"

		return []*Note{&row}, nil
	})
	if err != nil {
		panic(err)
	}

	fmt.Println(written.Outcome, written.After)
	// Output:
	// [{n1 Groceries}] 1
	// ok [{n1 Shopping}]
}
