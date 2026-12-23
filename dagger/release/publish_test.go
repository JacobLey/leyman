package release_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"testing"

	"github.com/JacobLey/leyman/dagger/release"
)

// commandError is a failed command, with what it printed to its standard error.
type commandError struct {
	message, stderr string
}

func (e *commandError) Error() string {
	return e.message
}

// exitError is a command that failed printing only that to its standard error.
func exitError(stderr string) *commandError {
	return &commandError{message: "process exited with status 1", stderr: stderr}
}

// stderrOf reads a commandError's standard error, as the Dagger module reads a failed exec's.
func stderrOf(err error) string {
	if command, ok := errors.AsType[*commandError](err); ok {
		return command.stderr
	}

	return ""
}

// publisher records each publish, and fails those with an error in failures.
type publisher struct {
	calls    []string
	failures map[string]error
}

func (p *publisher) publish(_ context.Context, i int, pkg release.Package, distTag string) error {
	p.calls = append(p.calls, fmt.Sprintf("%d %s@%s %q", i, pkg.Name, pkg.Version, distTag))

	return p.failures[pkg.Name]
}

//nolint:funlen // One table of cases
func TestPublish(t *testing.T) {
	t.Parallel()

	alreadyPublished := exitError(
		"npm notice Publishing to https://registry.npmjs.org/ with tag latest and public access\n" +
			"npm error code E403\n" +
			"npm error 403 403 Forbidden - PUT https://registry.npmjs.org/b - You cannot publish over the previously published versions: 1.0.0.\n",
	)

	for _, test := range []struct {
		name     string
		onNPM    []release.Package
		pkgs     []release.Package
		replies  map[string]reply
		failures map[string]error
		calls    []string
		results  string
	}{
		{
			name:     "nothing",
			onNPM:    nil,
			pkgs:     []release.Package{},
			replies:  map[string]reply{},
			failures: map[string]error{},
			calls:    nil,
			results:  "",
		},
		{
			name:     "what npm has listed first, and never published",
			onNPM:    []release.Package{pkg("@scope/b", "2.0.0"), pkg("a", "1.0.0")},
			pkgs:     []release.Package{pkg("c", "1.0.0")},
			replies:  map[string]reply{},
			failures: map[string]error{},
			calls:    []string{`0 c@1.0.0 ""`},
			results:  "on npm @scope/b@2.0.0\non npm a@1.0.0\npublished c@1.0.0",
		},
		{
			name:     "all published, in the order given, each under its dist-tag",
			onNPM:    nil,
			pkgs:     []release.Package{pkg("b", "1.0.0"), pkg("a", "1.0.0"), pkg("c", "0.2.1")},
			replies:  map[string]reply{"/a/latest": {status: http.StatusOK, body: `{"version":"2.0.0"}`}},
			failures: map[string]error{},
			calls:    []string{`0 b@1.0.0 ""`, `1 a@1.0.0 "release-1"`, `2 c@0.2.1 ""`},
			results:  "published b@1.0.0\npublished a@1.0.0\npublished c@0.2.1",
		},
		{
			name:     "one already published, which the rest still follow",
			onNPM:    nil,
			pkgs:     []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
			replies:  map[string]reply{},
			failures: map[string]error{"b": alreadyPublished},
			calls:    []string{`0 a@1.0.0 ""`, `1 b@1.0.0 ""`, `2 c@1.0.0 ""`},
			results:  "published a@1.0.0\nalready published b@1.0.0\npublished c@1.0.0",
		},
		{
			name:    "a failure, after which nothing is attempted",
			onNPM:   nil,
			pkgs:    []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
			replies: map[string]reply{},
			failures: map[string]error{
				"b": exitError("npm error code ENEEDAUTH\nnpm error need auth\n"),
				"c": alreadyPublished,
			},
			calls:   []string{`0 a@1.0.0 ""`, `1 b@1.0.0 ""`},
			results: "published a@1.0.0\nfailed b@1.0.0: process exited with status 1",
		},
		{
			name:     "a failure's message on one line",
			onNPM:    nil,
			pkgs:     []release.Package{pkg("a", "1.0.0")},
			replies:  map[string]reply{},
			failures: map[string]error{"a": &commandError{message: "exit code: 1\n\n  Stderr:\n\tnpm error code E404  \n", stderr: ""}},
			calls:    []string{`0 a@1.0.0 ""`},
			results:  "failed a@1.0.0: exit code: 1 Stderr: npm error code E404",
		},
		{
			name:    "only standard error tells a version already published",
			onNPM:   nil,
			pkgs:    []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0")},
			replies: map[string]reply{},
			failures: map[string]error{
				"a": &commandError{message: "You cannot publish over the previously published versions: 1.0.0.", stderr: ""},
			},
			calls:   []string{`0 a@1.0.0 ""`},
			results: "failed a@1.0.0: You cannot publish over the previously published versions: 1.0.0.",
		},
		{
			name:     "a failed dist-tag lookup is that package's failure",
			onNPM:    nil,
			pkgs:     []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
			replies:  map[string]reply{"/b/latest": {status: http.StatusInternalServerError, body: ""}},
			failures: map[string]error{},
			calls:    []string{`0 a@1.0.0 ""`},
			results:  "published a@1.0.0\nfailed b@1.0.0: checking latest b on npm: 500 Internal Server Error",
		},
		{
			name:     "a version latest can't be compared with is that package's failure",
			onNPM:    nil,
			pkgs:     []release.Package{pkg("a", "1.0")},
			replies:  map[string]reply{"/a/latest": {status: http.StatusOK, body: `{"version":"1.0.0"}`}},
			failures: map[string]error{},
			calls:    nil,
			results:  `failed a@1.0: parsing version "1.0": unexpected EOF`,
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			registry, _ := newRegistry(t, test.replies)
			npm := &publisher{calls: nil, failures: test.failures}
			versions := release.Versions{OnRegistry: test.onNPM, Unpublished: test.pkgs}

			if results := release.Publish(t.Context(), registry, versions, npm.publish, stderrOf); results != test.results {
				t.Fatalf("got %q, expected %q", results, test.results)
			}

			if !slices.Equal(npm.calls, test.calls) {
				t.Fatalf("published %q, expected %q", npm.calls, test.calls)
			}
		})
	}
}

func TestPublishLooksUpEachDistTagJustBeforeItsPublish(t *testing.T) {
	t.Parallel()

	registry, fake := newRegistry(t, map[string]reply{})
	order := []string{}

	results := release.Publish(
		t.Context(),
		registry,
		release.Versions{OnRegistry: nil, Unpublished: []release.Package{pkg("a", "1.0.0"), pkg("@scope/b", "1.0.0")}},
		func(_ context.Context, _ int, pkg release.Package, _ string) error {
			order = append(order, fake.requests()[len(fake.requests())-1], "publish "+pkg.Name)

			return nil
		},
		stderrOf,
	)
	if results != "published a@1.0.0\npublished @scope/b@1.0.0" {
		t.Fatalf("got %q", results)
	}

	if !slices.Equal(order, []string{"/a/latest", "publish a", "/@scope%2Fb/latest", "publish @scope/b"}) {
		t.Fatalf("got %q", order)
	}
}
