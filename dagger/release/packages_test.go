package release_test

import (
	"context"
	"errors"
	"io/fs"
	"net/http"
	"slices"
	"testing"

	"github.com/JacobLey/leyman/dagger/release"
)

// files reads from a map of paths to contents, with fs.ErrNotExist for any other path.
func files(contents map[string]string) release.ReadFile {
	return func(_ context.Context, file string) (string, error) {
		if text, ok := contents[file]; ok {
			return text, nil
		}

		return "", fs.ErrNotExist
	}
}

func pkg(name, version string) release.Package {
	return release.Package{Name: name, Version: version, Path: "/workspace/" + name, Private: false}
}

func names(pkgs []release.Package) []string {
	names := make([]string, 0, len(pkgs))
	for _, pkg := range pkgs {
		names = append(names, pkg.Name)
	}

	return names
}

func TestParsePackages(t *testing.T) {
	t.Parallel()

	pkgs, err := release.ParsePackages(`[
		{"name":"a","version":"1.0.0","path":"/workspace/a","private":false},
		{"name":"b","version":"0.0.0","path":"/workspace/b","private":true},
		{"name":"c","version":"2.0.0","path":"/workspace/c"}
	]`)
	if err != nil {
		t.Fatal(err)
	}

	expected := []release.Package{
		{Name: "a", Version: "1.0.0", Path: "/workspace/a", Private: false},
		{Name: "b", Version: "0.0.0", Path: "/workspace/b", Private: true},
		{Name: "c", Version: "2.0.0", Path: "/workspace/c", Private: false},
	}
	if !slices.Equal(pkgs, expected) {
		t.Fatalf("got %+v", pkgs)
	}

	_, err = release.ParsePackages("WARN something\n[]")
	expectError(t, err, "parsing workspace packages: invalid character 'W' looking for beginning of value")
}

//nolint:funlen // One table of cases
func TestInDependencyOrder(t *testing.T) {
	t.Parallel()

	for _, test := range []struct {
		name     string
		pkgs     []release.Package
		files    map[string]string
		expected []string
		err      string
	}{
		{
			name:     "nothing",
			pkgs:     []release.Package{},
			files:    map[string]string{},
			expected: []string{},
			err:      "",
		},
		{
			name: "by name without dependencies",
			pkgs: []release.Package{pkg("c", "1.0.0"), pkg("a", "1.0.0"), pkg("b", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{}`,
				"/workspace/b/package.json": `{}`,
				"/workspace/c/package.json": `{}`,
			},
			expected: []string{"a", "b", "c"},
			err:      "",
		},
		{
			name: "dependencies first, then by name",
			pkgs: []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0"), pkg("d", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"dependencies":{"d":"workspace:^"}}`,
				"/workspace/b/package.json": `{"dependencies":{"a":"workspace:^","c":"workspace:^"}}`,
				"/workspace/c/package.json": `{}`,
				"/workspace/d/package.json": `{}`,
			},
			expected: []string{"c", "d", "a", "b"},
			err:      "",
		},
		{
			name: "peer and optional dependencies count",
			pkgs: []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"peerDependencies":{"b":"^1.0.0"}}`,
				"/workspace/b/package.json": `{"optionalDependencies":{"c":"^1.0.0"}}`,
				"/workspace/c/package.json": `{}`,
			},
			expected: []string{"c", "b", "a"},
			err:      "",
		},
		{
			name: "dev dependencies don't",
			pkgs: []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"devDependencies":{"b":"workspace:^"}}`,
				"/workspace/b/package.json": `{"devDependencies":{"a":"workspace:^"}}`,
			},
			expected: []string{"a", "b"},
			err:      "",
		},
		{
			name: "a dependency not being published doesn't",
			pkgs: []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"dependencies":{"z":"workspace:^","left-pad":"^1.0.0"}}`,
				"/workspace/b/package.json": `{}`,
			},
			expected: []string{"a", "b"},
			err:      "",
		},
		{
			name: "a package depending on itself doesn't",
			pkgs: []release.Package{pkg("b", "1.0.0"), pkg("a", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"peerDependencies":{"a":"*"}}`,
				"/workspace/b/package.json": `{}`,
			},
			expected: []string{"a", "b"},
			err:      "",
		},
		{
			name: "a cycle",
			pkgs: []release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
			files: map[string]string{
				"/workspace/a/package.json": `{"dependencies":{"b":"workspace:^"}}`,
				"/workspace/b/package.json": `{"peerDependencies":{"a":"workspace:^"}}`,
				"/workspace/c/package.json": `{}`,
			},
			expected: nil,
			err:      "workspace packages depend on each other in a cycle: map[a:[b] b:[a]]",
		},
		{
			name:     "a package.json it can't read",
			pkgs:     []release.Package{pkg("a", "1.0.0")},
			files:    map[string]string{},
			expected: nil,
			err:      "file does not exist",
		},
		{
			name:     "a package.json it can't parse",
			pkgs:     []release.Package{pkg("a", "1.0.0")},
			files:    map[string]string{"/workspace/a/package.json": `{"dependencies":[]}`},
			expected: nil,
			err:      "parsing json: cannot unmarshal array into Go struct field publishedDependencies.dependencies of type map[string]string",
		},
	} {
		t.Run(test.name, func(t *testing.T) {
			t.Parallel()

			sorted, err := release.InDependencyOrder(t.Context(), test.pkgs, files(test.files))
			if test.err != "" {
				expectError(t, err, test.err)
			} else if err != nil {
				t.Fatal(err)
			}

			if got := names(sorted); !slices.Equal(got, test.expected) {
				t.Fatalf("got %q, expected %q", got, test.expected)
			}
		})
	}
}

func TestInDependencyOrderKeepsEachPackageWhole(t *testing.T) {
	t.Parallel()

	sorted, err := release.InDependencyOrder(
		t.Context(),
		[]release.Package{{Name: "a", Version: "1.2.3", Path: "/elsewhere/a", Private: false}},
		files(map[string]string{"/elsewhere/a/package.json": `{}`}),
	)
	if err != nil {
		t.Fatal(err)
	}

	if !slices.Equal(sorted, []release.Package{{Name: "a", Version: "1.2.3", Path: "/elsewhere/a", Private: false}}) {
		t.Fatalf("got %+v", sorted)
	}
}

func TestCompare(t *testing.T) {
	t.Parallel()

	published := reply{status: http.StatusOK, body: `{}`}
	private := release.Package{Name: "private", Version: "1.0.0", Path: "/workspace/private", Private: true}

	registry, fake := newRegistry(t, map[string]reply{
		"/b/1.0.0": published,
		// A name set up by hand, whose package has had no release
		"/new/0.0.0":        published,
		"/@scope%2Fd/3.0.0": published,
	})

	versions, err := release.Compare(
		t.Context(),
		registry,
		[]release.Package{pkg("a", "2.0.0"), private, pkg("b", "1.0.0"), pkg("c", "1.0.0"), pkg("new", "0.0.0"), pkg("@scope/d", "3.0.0")},
		files(map[string]string{
			"/workspace/a/package.json": `{"dependencies":{"b":"workspace:^","c":"workspace:^"}}`,
			"/workspace/c/package.json": `{}`,
		}),
	)
	if err != nil {
		t.Fatal(err)
	}

	if got := names(versions.Unpublished); !slices.Equal(got, []string{"c", "a"}) {
		t.Fatalf("got %q unpublished", got)
	}

	if got := names(versions.OnRegistry); !slices.Equal(got, []string{"b", "@scope/d"}) {
		t.Fatalf("got %q on the registry", got)
	}

	// The private package is never asked about, and a version that 404s is checked for having been published before
	expectRequests(t, fake, "/a/2.0.0", "/a", "/b/1.0.0", "/c/1.0.0", "/c", "/new/0.0.0", "/@scope%2Fd/3.0.0")
}

func TestCompareStopsAtARegistryError(t *testing.T) {
	t.Parallel()

	read := false
	registry, fake := newRegistry(t, map[string]reply{"/b/1.0.0": {status: http.StatusBadGateway, body: ""}})

	_, err := release.Compare(
		t.Context(),
		registry,
		[]release.Package{pkg("a", "1.0.0"), pkg("b", "1.0.0"), pkg("c", "1.0.0")},
		func(context.Context, string) (string, error) {
			read = true

			return "", errors.New("unexpected read")
		},
	)
	expectError(t, err, "checking b@1.0.0 on npm: 502 Bad Gateway")

	if read {
		t.Fatal("read a package.json")
	}

	expectRequests(t, fake, "/a/1.0.0", "/a", "/b/1.0.0")
}

func TestCompareReturnsTheOrderError(t *testing.T) {
	t.Parallel()

	registry, _ := newRegistry(t, map[string]reply{})

	_, err := release.Compare(t.Context(), registry, []release.Package{pkg("a", "1.0.0")}, files(map[string]string{}))
	if !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("got %v", err)
	}
}
