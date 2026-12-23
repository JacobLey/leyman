// Package release decides what a release of the workspace's npm packages does: which packages to publish and in what
// order, the dist-tag each goes under, what each publish's result reports, and the notes of a version PR.
//
// It knows nothing of Dagger. The Dagger module (`dagger/main.go`) reads files and runs commands through the engine,
// and hands this package their contents and functions that run them, so every decision here is tested without one.
package release

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"sort"
)

// Package is a workspace package, as `pnpm ls --recursive --depth -1 --json` lists it.
type Package struct {
	Name    string `json:"name"`
	Version string `json:"version"`
	// Absolute path of its directory
	Path    string `json:"path"`
	Private bool   `json:"private"`
}

// ParsePackages reads the workspace's packages from the output of `pnpm ls --recursive --depth -1 --json`.
func ParsePackages(pnpmLs string) ([]Package, error) {
	var pkgs []Package
	if err := json.Unmarshal([]byte(pnpmLs), &pkgs); err != nil {
		return nil, fmt.Errorf("parsing workspace packages: %w", err)
	}

	return pkgs, nil
}

// ReadFile returns the contents of a file, by its path.
type ReadFile func(ctx context.Context, file string) (string, error)

// The version a package starts at. Its name is set up on npm by publishing an empty package under it by hand, which is
// no release: it has no provenance, and gets no tag.
const placeholderVersion = "0.0.0"

// Versions is the public packages at their current versions, by whether the registry has that version.
type Versions struct {
	// Those it has, but for a placeholder (`0.0.0`), in the order given
	OnRegistry []Package
	// Those it doesn't have, in dependency order (see InDependencyOrder)
	Unpublished []Package
}

// Compare asks the registry which public packages' current versions it has, reading the package.json of each one it
// doesn't with read. The registry is asked about one package at a time, and a version it has published before is an
// error (see Registry.VersionExists).
func Compare(ctx context.Context, registry Registry, pkgs []Package, read ReadFile) (Versions, error) {
	onRegistry, unpublished := []Package{}, []Package{}

	for _, pkg := range pkgs {
		if pkg.Private {
			continue
		}

		exists, err := registry.VersionExists(ctx, pkg.Name, pkg.Version)
		if err != nil {
			return Versions{}, err
		}

		switch {
		case !exists:
			unpublished = append(unpublished, pkg)
		case pkg.Version != placeholderVersion:
			onRegistry = append(onRegistry, pkg)
		}
	}

	sorted, err := InDependencyOrder(ctx, unpublished, read)
	if err != nil {
		return Versions{}, err
	}

	return Versions{OnRegistry: onRegistry, Unpublished: sorted}, nil
}

// The dependencies a package needs once installed from npm: all but `devDependencies`.
type publishedDependencies struct {
	Dependencies         map[string]string `json:"dependencies"`
	PeerDependencies     map[string]string `json:"peerDependencies"`
	OptionalDependencies map[string]string `json:"optionalDependencies"`
}

// InDependencyOrder sorts packages so each comes after the packages it depends on, and otherwise by name, reading each
// one's `<path>/package.json` with read. `Publish` stops at the first failure, so a package is never published while a
// dependency it needs isn't.
func InDependencyOrder(ctx context.Context, pkgs []Package, read ReadFile) ([]Package, error) {
	byName := map[string]Package{}
	for _, pkg := range pkgs {
		byName[pkg.Name] = pkg
	}

	needs, err := dependenciesWithin(ctx, pkgs, byName, read)
	if err != nil {
		return nil, err
	}

	sorted := []Package{}

	done := map[string]bool{}
	for len(sorted) < len(pkgs) {
		ready := readyPackages(byName, needs, done)
		if len(ready) == 0 {
			return nil, fmt.Errorf("workspace packages depend on each other in a cycle: %v", needs)
		}

		for _, name := range ready {
			done[name] = true
			sorted = append(sorted, byName[name])
		}
	}

	return sorted, nil
}

// Each package's dependencies being published with it, as only those can be out of order.
func dependenciesWithin(
	ctx context.Context,
	pkgs []Package,
	byName map[string]Package,
	read ReadFile,
) (map[string][]string, error) {
	needs := map[string][]string{}

	for _, pkg := range pkgs {
		var deps publishedDependencies
		if err := readJSON(ctx, read, pkg.Path+"/package.json", &deps); err != nil {
			return nil, err
		}

		for _, group := range []map[string]string{deps.Dependencies, deps.PeerDependencies, deps.OptionalDependencies} {
			for name := range group {
				if _, ok := byName[name]; ok && name != pkg.Name {
					needs[pkg.Name] = append(needs[pkg.Name], name)
				}
			}
		}
	}

	return needs, nil
}

// The packages not yet done whose dependencies all are, by name.
func readyPackages(byName map[string]Package, needs map[string][]string, done map[string]bool) []string {
	ready := []string{}

	for name := range byName {
		if !done[name] && !slices.ContainsFunc(needs[name], func(dep string) bool { return !done[dep] }) {
			ready = append(ready, name)
		}
	}

	sort.Strings(ready)

	return ready
}

// Reads a JSON file into target.
func readJSON(ctx context.Context, read ReadFile, file string, target any) error {
	contents, err := read(ctx, file)
	if err != nil {
		return err
	}

	if err := json.Unmarshal([]byte(contents), target); err != nil {
		return fmt.Errorf("parsing %w", err)
	}

	return nil
}
