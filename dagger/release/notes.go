package release

import (
	"context"
	"fmt"
	"path"
	"slices"
	"sort"
	"strings"
)

// GitHub rejects PR bodies over 65536 characters.
const maxNotesLength = 65000

// Changeset is the change `changeset version` makes to the workspace, read file by file. Paths are relative to the
// workspace root.
type Changeset struct {
	// The files the change modifies
	ModifiedPaths func(ctx context.Context) ([]string, error)
	// A file's contents before the change
	Before ReadFile
	// A file's contents after the change
	After ReadFile
	// Whether a file exists after the change
	ExistsAfter func(ctx context.Context, file string) (bool, error)
}

// Notes describes what a version PR would release, as its body: each public package's version bump, then the changelog
// section added for it. It fails for a version the registry has published before (see Registry.CheckNeverPublished),
// rather than open a version PR whose merge npm would refuse to publish.
func Notes(ctx context.Context, registry Registry, changes Changeset) (string, error) {
	paths, err := changes.ModifiedPaths(ctx)
	if err != nil {
		return "", err
	}

	releases := []release{}

	for _, file := range paths {
		if path.Base(file) != "package.json" {
			continue
		}

		found, err := releaseIn(ctx, changes, file)
		if err != nil {
			return "", err
		}

		if found != nil {
			releases = append(releases, *found)
		}
	}

	// Fails the version job rather than open a version PR whose merge npm would refuse to publish
	for _, found := range releases {
		if err := registry.CheckNeverPublished(ctx, found.name, found.to); err != nil {
			return "", err
		}
	}

	return releaseNotes(releases), nil
}

// One package's version bump in a version PR.
type release struct {
	name, from, to, bump, changelog string
}

// What the change to a package.json releases, if anything.
func releaseIn(ctx context.Context, changes Changeset, file string) (*release, error) {
	var before, after Package
	if err := readJSON(ctx, changes.Before, file, &before); err != nil {
		return nil, err
	}

	if err := readJSON(ctx, changes.After, file, &after); err != nil {
		return nil, err
	}
	// Private packages are only bumped for their internal dependencies, and never published
	if after.Private || before.Version == after.Version {
		return nil, nil //nolint:nilnil // Having nothing to release isn't a failure
	}

	changelog, err := changelogSection(ctx, changes, path.Dir(file), after.Version)
	if err != nil {
		return nil, err
	}

	return &release{after.Name, before.Version, after.Version, bumpType(before.Version, after.Version), changelog}, nil
}

// The summary table, then each package's changelog while they fit in a PR body.
func releaseNotes(releases []release) string {
	bumpRank := func(bump string) int { return slices.Index([]string{"major", "minor", "patch"}, bump) }
	// Biggest bumps first, as they need the most review
	sort.Slice(releases, func(i, j int) bool {
		if rank, other := bumpRank(releases[i].bump), bumpRank(releases[j].bump); rank != other {
			return rank < other
		}

		return releases[i].name < releases[j].name
	})

	summary := make([]string, 0, len(releases)+1)
	summary = append(summary, "Merging this PR publishes the packages below to npm.\n\n| Package | Bump | Version |\n| --- | --- | --- |")
	notes := make([]string, 0, len(releases))

	for _, r := range releases {
		summary = append(summary, fmt.Sprintf("| `%s` | %s | %s → **%s** |", r.name, r.bump, r.from, r.to))
		notes = append(notes, strings.TrimSpace(fmt.Sprintf("## %s@%s\n\n%s", r.name, r.to, r.changelog)))
	}

	body := strings.Join(append([]string{strings.Join(summary, "\n")}, notes...), "\n\n")
	if len(body) > maxNotesLength {
		return strings.Join(summary, "\n") +
			"\n\nThe changelogs are too long to include here; see each package's CHANGELOG.md in this PR."
	}

	return body
}

// The most significant part of a release version that changed: `major`, `minor` or `patch`.
func bumpType(from string, to string) string {
	before, after := strings.Split(from, "."), strings.Split(to, ".")
	for i, bump := range []string{"major", "minor"} {
		if i >= len(before) || i >= len(after) || before[i] != after[i] {
			return bump
		}
	}

	return "patch"
}

// The body of the `## <version>` section of a package's CHANGELOG.md after the change, if it has one.
func changelogSection(ctx context.Context, changes Changeset, pkg string, version string) (string, error) {
	file := path.Join(pkg, "CHANGELOG.md")
	if exists, err := changes.ExistsAfter(ctx, file); err != nil || !exists {
		return "", err
	}

	changelog, err := changes.After(ctx, file)
	if err != nil {
		return "", err
	}

	_, section, found := strings.Cut(changelog, "\n## "+version+"\n")
	if !found {
		return "", nil
	}

	if next := strings.Index(section, "\n## "); next != -1 {
		section = section[:next]
	}

	return strings.TrimSpace(section), nil
}
