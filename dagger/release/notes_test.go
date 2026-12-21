package release_test

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"strings"
	"testing"

	"github.com/JacobLey/leyman/dagger/release"
)

// changeset is a change to the workspace whose files are maps of paths to contents, with fs.ErrNotExist for any other
// path.
func changeset(paths []string, before, after map[string]string) release.Changeset {
	return release.Changeset{
		ModifiedPaths: func(context.Context) ([]string, error) { return paths, nil },
		Before:        files(before),
		After:         files(after),
		ExistsAfter: func(_ context.Context, file string) (bool, error) {
			_, ok := after[file]

			return ok, nil
		},
	}
}

// packageJSON is a package.json's contents.
func packageJSON(name, version string, private bool) string {
	if private {
		return `{"name":"` + name + `","version":"` + version + `","private":true}`
	}

	return `{"name":"` + name + `","version":"` + version + `","dependencies":{"x":"workspace:^"}}`
}

// bumped is a change to one public package's version, with no changelog.
func bumped(from, to string) release.Changeset {
	return changeset(
		[]string{"pkg/package.json"},
		map[string]string{"pkg/package.json": packageJSON("pkg", from, false)},
		map[string]string{"pkg/package.json": packageJSON("pkg", to, false)},
	)
}

//nolint:funlen // One changeset and its notes, written out whole
func TestNotes(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{})

	notes, err := release.Notes(t.Context(), registry, changeset(
		[]string{
			"packages/d/package.json",
			"packages/a/CHANGELOG.md",
			"packages/a/package.json",
			"packages/f/package.json",
			"packages/e/package.json",
			"packages/c/package.json",
			"packages/b/package.json",
			"packages/g/package.json",
			"pnpm-lock.yaml",
		},
		map[string]string{
			"packages/a/package.json": packageJSON("a", "1.2.3", false),
			"packages/b/package.json": packageJSON("b", "1.0.0", false),
			"packages/c/package.json": packageJSON("c", "0.1.0", false),
			"packages/d/package.json": packageJSON("d", "1.0.0", false),
			"packages/e/package.json": packageJSON("@scope/e", "1.0.0", false),
			"packages/f/package.json": packageJSON("f", "1.0.0", true),
			"packages/g/package.json": `{"name":"g","version":"1.0.0"}`,
		},
		map[string]string{
			"packages/a/package.json": packageJSON("a", "1.3.0", false),
			// The section in the middle of the file ends at the next
			"packages/a/CHANGELOG.md": "# a\n\n## 1.3.0\n\n### Minor Changes\n\n- abc1234: Add a thing\n\n## 1.2.3\n\n### Patch Changes\n\n- def5678: Fix a thing\n",
			"packages/b/package.json": packageJSON("b", "2.0.0", false),
			// The last section in the file ends with it
			"packages/b/CHANGELOG.md": "# b\n\n## 2.0.0\n\n### Major Changes\n\n- 1111111: Break a thing\n\n  Over two paragraphs\n",
			// No CHANGELOG.md
			"packages/c/package.json": packageJSON("c", "0.1.1", false),
			// No section for its version
			"packages/d/package.json": packageJSON("d", "1.1.0", false),
			"packages/d/CHANGELOG.md": "# d\n\n## 1.0.0\n\n- Start\n",
			// A section at the very start of the file has no line before it, so it isn't found
			"packages/e/package.json": packageJSON("@scope/e", "2.0.0", false),
			"packages/e/CHANGELOG.md": "## 2.0.0\n\n- Break everything\n",
			// Private, so never published
			"packages/f/package.json": packageJSON("f", "1.1.0", true),
			"packages/f/CHANGELOG.md": "# f\n\n## 1.1.0\n\n- Private\n",
			// Its dependencies changed, but not its version
			"packages/g/package.json": `{"name":"g","version":"1.0.0","dependencies":{"a":"^1.3.0"}}`,
		},
	))
	if err != nil {
		t.Fatal(err)
	}

	expected := "Merging this PR publishes the packages below to npm.\n" +
		"\n" +
		"| Package | Bump | Version |\n" +
		"| --- | --- | --- |\n" +
		"| `@scope/e` | major | 1.0.0 → **2.0.0** |\n" +
		"| `b` | major | 1.0.0 → **2.0.0** |\n" +
		"| `a` | minor | 1.2.3 → **1.3.0** |\n" +
		"| `d` | minor | 1.0.0 → **1.1.0** |\n" +
		"| `c` | patch | 0.1.0 → **0.1.1** |\n" +
		"\n" +
		"## @scope/e@2.0.0\n" +
		"\n" +
		"## b@2.0.0\n" +
		"\n" +
		"### Major Changes\n" +
		"\n" +
		"- 1111111: Break a thing\n" +
		"\n" +
		"  Over two paragraphs\n" +
		"\n" +
		"## a@1.3.0\n" +
		"\n" +
		"### Minor Changes\n" +
		"\n" +
		"- abc1234: Add a thing\n" +
		"\n" +
		"## d@1.1.0\n" +
		"\n" +
		"## c@0.1.1"
	if notes != expected {
		t.Fatalf("got\n%s\nexpected\n%s", notes, expected)
	}

	// Each package released is checked for a version published before, in the order of the paths
	expectRequests(t, fake, "/d", "/a", "/@scope%2Fe", "/c", "/b")
}

func TestNotesWithNothingToRelease(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{})

	notes, err := release.Notes(t.Context(), registry, changeset([]string{}, map[string]string{}, map[string]string{}))
	if err != nil {
		t.Fatal(err)
	}

	if notes != "Merging this PR publishes the packages below to npm.\n\n| Package | Bump | Version |\n| --- | --- | --- |" {
		t.Fatalf("got %q", notes)
	}

	expectRequests(t, fake)
}

func TestNotesBump(t *testing.T) {
	t.Parallel()

	for _, test := range []struct{ from, to, bump string }{
		{from: "1.0.0", to: "2.0.0", bump: "major"},
		{from: "1.0.0", to: "1.1.0", bump: "minor"},
		{from: "1.0.0", to: "1.0.1", bump: "patch"},
		{from: "2.0.0", to: "1.0.0", bump: "major"},
		// Below 1.0, a minor is still a minor
		{from: "0.1.0", to: "0.2.0", bump: "minor"},
		{from: "0.1.0", to: "1.0.0", bump: "major"},
		// Only the parts before the second dot are compared
		{from: "1.0.0", to: "2.0.0-beta.0", bump: "major"},
		{from: "1.0.0-beta.0", to: "1.0.0", bump: "patch"},
		{from: "1.0.0-beta.0", to: "1.0.0-beta.1", bump: "patch"},
		{from: "1.2", to: "1.2.1", bump: "patch"},
		{from: "1.2.3", to: "1.2", bump: "patch"},
		{from: "1.2.3.4", to: "1.2.3.5", bump: "patch"},
		// A version without a second part bumps at least the minor
		{from: "1", to: "2", bump: "major"},
		{from: "1", to: "1.0.1", bump: "minor"},
		{from: "1.0.1", to: "1", bump: "minor"},
	} {
		t.Run(test.from+" to "+test.to, func(t *testing.T) {
			t.Parallel()

			registry, _ := newRegistry(t, map[string]reply{})

			notes, err := release.Notes(t.Context(), registry, bumped(test.from, test.to))
			if err != nil {
				t.Fatal(err)
			}

			if row := "| `pkg` | " + test.bump + " | " + test.from + " → **" + test.to + "** |"; !strings.Contains(notes, "\n"+row+"\n") {
				t.Fatalf("got\n%s\nexpected the row %s", notes, row)
			}
		})
	}
}

func TestNotesLeaveOutChangelogsOverTheLimit(t *testing.T) {
	t.Parallel()

	summary := "Merging this PR publishes the packages below to npm.\n" +
		"\n" +
		"| Package | Bump | Version |\n" +
		"| --- | --- | --- |\n" +
		"| `pkg` | major | 1.0.0 → **2.0.0** |"

	notes := func(changelogLength int) string {
		t.Helper()

		changes := bumped("1.0.0", "2.0.0")
		section := strings.Repeat("x", changelogLength)
		changes.After = files(map[string]string{
			"pkg/package.json": packageJSON("pkg", "2.0.0", false),
			"pkg/CHANGELOG.md": "# pkg\n\n## 2.0.0\n\n" + section + "\n",
		})
		changes.ExistsAfter = func(context.Context, string) (bool, error) { return true, nil }

		registry, _ := newRegistry(t, map[string]reply{})

		body, err := release.Notes(t.Context(), registry, changes)
		if err != nil {
			t.Fatal(err)
		}

		return body
	}

	// GitHub's limit is 65,536 characters, counted here in bytes
	fits := 65000 - len(summary+"\n\n## pkg@2.0.0\n\n")
	if body := notes(fits); len(body) != 65000 || !strings.HasPrefix(body, summary+"\n\n## pkg@2.0.0\n\nxxx") {
		t.Fatalf("got %d characters starting %q", len(body), body[:200])
	}

	expected := summary + "\n\nThe changelogs are too long to include here; see each package's CHANGELOG.md in this PR."
	if body := notes(fits + 1); body != expected {
		t.Fatalf("got %d characters starting %q", len(body), body[:200])
	}
}

//nolint:funlen // One table of cases
func TestNotesErrors(t *testing.T) {
	t.Parallel()

	failure := errors.New("engine failure")

	for _, test := range []struct {
		name    string
		changes func() release.Changeset
		err     string
	}{
		{
			name: "listing the paths",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.ModifiedPaths = func(context.Context) ([]string, error) { return nil, failure }

				return changes
			},
			err: "engine failure",
		},
		{
			name: "reading the package.json before",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.Before = files(map[string]string{})

				return changes
			},
			err: "file does not exist",
		},
		{
			name: "parsing the package.json before",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.Before = files(map[string]string{"pkg/package.json": `{"version":1}`})

				return changes
			},
			err: "parsing json: cannot unmarshal number into Go struct field Package.version of type string",
		},
		{
			name: "reading the package.json after",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.After = files(map[string]string{})

				return changes
			},
			err: "file does not exist",
		},
		{
			name: "parsing the package.json after",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.After = files(map[string]string{"pkg/package.json": `[`})

				return changes
			},
			err: "parsing unexpected end of JSON input",
		},
		{
			name: "checking for a changelog",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.ExistsAfter = func(context.Context, string) (bool, error) { return true, failure }

				return changes
			},
			err: "engine failure",
		},
		{
			name: "reading the changelog",
			changes: func() release.Changeset {
				changes := bumped("1.0.0", "1.0.1")
				changes.ExistsAfter = func(context.Context, string) (bool, error) { return true, nil }

				return changes
			},
			err: "file does not exist",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			registry, fake := newRegistry(t, map[string]reply{})

			_, err := release.Notes(t.Context(), registry, test.changes())
			expectError(t, err, test.err)

			if test.err == "file does not exist" && !errors.Is(err, fs.ErrNotExist) {
				t.Fatalf("got %v, which isn't fs.ErrNotExist", err)
			}

			expectRequests(t, fake)
		})
	}
}

func TestNotesFailForAVersionPublishedBefore(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{
		"/b": {status: http.StatusOK, body: `{"time":{"1.0.0":"2026-01-01T00:00:00.000Z","2.0.0":"2026-01-02T00:00:00.000Z"}}`},
	})

	_, err := release.Notes(t.Context(), registry, changeset(
		[]string{"a/package.json", "b/package.json", "c/package.json"},
		map[string]string{
			"a/package.json": packageJSON("a", "1.0.0", false),
			"b/package.json": packageJSON("b", "1.0.0", false),
			"c/package.json": packageJSON("c", "1.0.0", false),
		},
		map[string]string{
			"a/package.json": packageJSON("a", "2.0.0", false),
			"b/package.json": packageJSON("b", "2.0.0", false),
			"c/package.json": packageJSON("c", "2.0.0", false),
		},
	))
	expectError(t, err, "b@2.0.0 was published to npm before and since unpublished, and npm never accepts a version twice: give it another version")

	expectRequests(t, fake, "/a", "/b")
}
