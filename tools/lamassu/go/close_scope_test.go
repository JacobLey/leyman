package lamassu_test

import (
	"errors"
	"slices"
	"testing"

	lamassu "github.com/JacobLey/leyman/tools/lamassu/go"
)

// TestCloseScope closes scopes over delegation (SPEC.md section 7.1), with the outputs of the TypeScript tests.
func TestCloseScope(t *testing.T) {
	t.Parallel()

	policies := readPolicies(t)
	cases := []struct {
		name   string
		policy string
		ids    []string
		want   []string
	}{
		{
			"a view reaches its delegates", "domain",
			[]string{"attachment.content"},
			[]string{"attachment.content", "document.body"},
		},
		{
			"a write op reaches the views it reads", "writes",
			[]string{"share.regrant"},
			[]string{"share.regrant", "share.entry", "document.body", "document.envelope", "folder.envelope"},
		},
		{
			"a delete reaches its views", "writes",
			[]string{"document.delete"},
			[]string{"document.delete", "document.envelope", "folder.envelope"},
		},
		{
			"an id listed twice is kept once", "writes",
			[]string{"document.envelope", "document.envelope"},
			[]string{"document.envelope", "folder.envelope"},
		},
		{"nothing listed, nothing reached", "writes", []string{}, []string{}},
		{"nil is nothing listed", "writes", nil, []string{}},
	}

	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			got, err := lamassu.CloseScope(policies[test.policy], test.ids)
			if err != nil {
				t.Fatal(err)
			}

			if got == nil || !slices.Equal(got, test.want) {
				t.Errorf("got %q, want %q", got, test.want)
			}
		})
	}
}

func TestCloseScopeRefusals(t *testing.T) {
	t.Parallel()

	policy := readPolicies(t)["writes"]

	for _, id := range []string{"document", "document.nope", "", "document.upsert", "folder.create", "share.edit"} {
		_, err := lamassu.CloseScope(policy, []string{id})
		if !errors.Is(err, lamassu.ErrUsage) {
			t.Errorf("%q: want a usage error, got %v", id, err)
		}
	}

	if _, err := lamassu.CloseScope(nil, []string{}); !errors.Is(err, lamassu.ErrUsage) {
		t.Errorf("no policy: want a usage error, got %v", err)
	}
}
