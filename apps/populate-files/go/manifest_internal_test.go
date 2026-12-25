package populatefiles

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	generatedsignature "github.com/JacobLey/leyman/tools/generated-signature/go"
)

// A path with no relative form, like one on another Windows volume, is listed as it is.
func TestRelativeToFallback(t *testing.T) {
	t.Parallel()

	if got := relativeTo("/dir", "relative"); got != "relative" {
		t.Errorf("got %s", got)
	}
}

// errRemove is how removing a file fails in TestRemoveError.
var errRemove = errors.New("cannot remove")

// A stale file that can't be removed fails the clean. It isn't parallel, as it swaps how files are removed.
//
//nolint:paralleltest // It swaps removeFile
func TestRemoveError(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "stale.txt"), nil, 0o600); err != nil {
		t.Fatal(err)
	}

	original := removeFile

	t.Cleanup(func() { removeFile = original })

	removeFile = func(string) error { return errRemove }

	_, err := PopulateFiles(nil, Options{
		Cwd: dir, TargetDir: "", Manifest: "", Write: true, DryRun: false, Force: false, Clean: true,
		UnsafeCleanUnlisted: true,
	})
	if !errors.Is(err, errRemove) {
		t.Errorf("got %v", err)
	}
}

// A manifest listing one file by two paths names both.
func TestLoadManifestDuplicate(t *testing.T) {
	t.Parallel()

	manifestPath := filepath.Join(t.TempDir(), "manifest.json")

	content := `{"version":1,"files":{"out/a.json":{"hash":"h"},"./out/a.json":{"hash":"h"}}}`
	if err := os.WriteFile(manifestPath, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	_, err := loadManifest(manifestPath)
	if !errors.Is(err, generatedsignature.ErrManifest) {
		t.Fatalf("got %v", err)
	}

	want := "reading " + manifestPath + ": invalid generated-signature manifest: lists ./out/a.json and out/a.json, " +
		"which are the same file"
	if err.Error() != want {
		t.Errorf("got %q", err.Error())
	}
}

// cleanListed cleans the project directory of dir, whose manifest lists a file, with Force.
func cleanListed(t *testing.T, dir, listed string) error {
	t.Helper()

	project := filepath.Join(dir, "project")
	writeTestFile(t, filepath.Join(project, manifestName), fmt.Sprintf(
		`{"version":1,"files":{%q:{"hash":%q}}}`, listed, generatedsignature.ContentHash([]byte("mine\n")),
	))

	_, err := PopulateFiles(nil, Options{
		Cwd: project, TargetDir: "out", Manifest: manifestName, Write: true, DryRun: false, Force: true, Clean: true,
		UnsafeCleanUnlisted: false,
	})

	return err
}

// Clean refuses a listed file outside of the manifest's directory and the target directory, naming its entry.
func TestCleanOutside(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	outside := filepath.Join(dir, "outside", "a.txt")
	writeTestFile(t, outside, "mine\n")
	writeTestFile(t, filepath.Join(dir, "project", "a.txt"), "mine\n")

	if err := os.Symlink(filepath.Dir(outside), filepath.Join(dir, "project", "link")); err != nil {
		t.Fatal(err)
	}

	for _, listed := range []string{"../outside/a.txt", outside, "link/a.txt"} {
		err := cleanListed(t, dir, listed)
		if !errors.Is(err, generatedsignature.ErrManifest) {
			t.Fatalf("%s: got %v", listed, err)
		}

		want := fmt.Sprintf("reading %s: %v: lists %s, which `clean` would remove, though it is outside of both the "+
			"manifest's directory and `targetDir`. Remove the entry, and the file too if it was generated",
			filepath.Join(dir, "project", manifestName), generatedsignature.ErrManifest, listed)
		if err.Error() != want {
			t.Errorf("got  %s\nwant %s", err, want)
		}

		expectContent(t, outside, "mine\n")
	}
}

// Clean removes a listed file through a link that stays inside, also when the target directory is itself a link.
func TestCleanLinkInside(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	target := filepath.Join(dir, "real")
	writeTestFile(t, filepath.Join(target, "sub", "a.txt"), "mine\n")

	if err := os.Mkdir(filepath.Join(dir, "project"), 0o750); err != nil {
		t.Fatal(err)
	}

	for link, leadsTo := range map[string]string{
		filepath.Join(target, "link"):        filepath.Join(target, "sub"),
		filepath.Join(dir, "project", "out"): target,
	} {
		if err := os.Symlink(leadsTo, link); err != nil {
			t.Fatal(err)
		}
	}

	if err := cleanListed(t, dir, "out/link/a.txt"); err != nil {
		t.Fatal(err)
	}

	expectNames(t, filepath.Join(target, "sub"))
}

// A directory that can't be resolved, of a listed file or the target, fails the clean rather than counting as gone.
func TestCleanUnresolvable(t *testing.T) {
	t.Parallel()

	for link, listed := range map[string]string{"link": "link/a.txt", "out": "a.txt"} {
		dir := t.TempDir()
		loop := filepath.Join(dir, "project", link)
		writeTestFile(t, filepath.Join(dir, "project", "a.txt"), "mine\n")

		if err := os.Symlink(loop, loop); err != nil {
			t.Fatal(err)
		}

		if err := cleanListed(t, dir, listed); err == nil || errors.Is(err, generatedsignature.ErrManifest) {
			t.Errorf("%s: got %v", link, err)
		}

		expectContent(t, filepath.Join(dir, "project", "a.txt"), "mine\n")
	}
}

// Another file that the sides of a merge conflict list differently, and that can't be read, fails the call before it
// writes anything.
func TestPopulateFileUnreadableOther(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "other"), 0o750); err != nil {
		t.Fatal(err)
	}

	side := `{"version":1,"files":{"other":{"hash":%q}}}`
	writeTestFile(t, filepath.Join(dir, manifestName), fmt.Sprintf(
		"<<<<<<< HEAD\n"+side+"\n=======\n"+side+"\n>>>>>>> topic\n", "v1:a", "v1:b",
	))

	_, err := PopulateFile(File{ManifestInputs: nil, Path: "a.txt", Content: nil, Signed: false}, Options{
		Cwd: dir, TargetDir: "", Manifest: manifestName, Write: true, DryRun: false, Force: false, Clean: false,
		UnsafeCleanUnlisted: false,
	})
	if err == nil || !strings.Contains(err.Error(), "reading "+filepath.Join(dir, "other")) {
		t.Errorf("got %v", err)
	}

	expectNames(t, dir, manifestName, "other")
}
