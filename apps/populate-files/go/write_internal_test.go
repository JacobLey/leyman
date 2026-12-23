package populatefiles

import (
	"bytes"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"syscall"
	"testing"
)

const manifestName = "manifest.json"

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()

	if err := os.MkdirAll(filepath.Dir(path), 0o750); err != nil {
		t.Fatal(err)
	}

	//nolint:gosec // A file of the test's directory
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}
}

func expectContent(t *testing.T, path, want string) {
	t.Helper()

	got, err := os.ReadFile(path) //nolint:gosec // A file of the test's directory
	if err != nil {
		t.Fatal(err)
	}

	if string(got) != want {
		t.Errorf("%s: got %q, expected %q", path, got, want)
	}
}

func expectNames(t *testing.T, dir string, want ...string) {
	t.Helper()

	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}

	got := make([]string, len(entries))
	for i, entry := range entries {
		got[i] = entry.Name()
	}

	if !slices.Equal(got, want) {
		t.Errorf("got %v, expected %v", got, want)
	}
}

func symlinkTo(t *testing.T, target, path string) {
	t.Helper()

	if err := os.Symlink(target, path); err != nil {
		t.Fatal(err)
	}
}

func textFile(path, content string) File {
	return File{ManifestInputs: nil, Path: path, Content: []byte(content), Signed: false}
}

func optionsIn(cwd, manifest string) Options {
	return Options{
		Cwd: cwd, TargetDir: "", Manifest: manifest, Check: false, DryRun: false, Force: false, Clean: manifest != "",
		UnsafeCleanUnlisted: false,
	}
}

// A manifest that was checked out with CRLF line breaks is up to date, and bytes that aren't text are compared exactly.
func TestLineBreaks(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	options := optionsIn(dir, manifestName)
	files := []File{textFile("a.txt", "a\n"), textFile("b.bin", "\xff\n")}

	if _, err := PopulateFiles(files, options); err != nil {
		t.Fatal(err)
	}

	for _, name := range []string{"a.txt", "b.bin", manifestName} {
		path := filepath.Join(dir, name)

		content, err := os.ReadFile(path) //nolint:gosec // A file of the test's directory
		if err != nil {
			t.Fatal(err)
		}

		writeTestFile(t, path, strings.ReplaceAll(string(content), "\n", "\r\n"))
	}

	options.DryRun = true

	results, err := PopulateFiles(files, options)
	if err != nil {
		t.Fatal(err)
	}

	updated := []bool{results[0].Updated, results[1].Updated, results[2].Updated}
	if !slices.Equal(updated, []bool{false, true, false}) {
		t.Errorf("got %v", results)
	}
}

// swap replaces how files are changed until the test ends, for failures a test can't cause for real as root.
func swap[T any](t *testing.T, function *T, replacement T) {
	t.Helper()

	original := *function

	t.Cleanup(func() { *function = original })

	*function = replacement
}

// A program that has the file open still reads all of the old content.
func TestReplacesFiles(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	path := filepath.Join(dir, "a.txt")
	writeTestFile(t, path, "old")

	reader, err := os.Open(path) //nolint:gosec // A file of the test's directory
	if err != nil {
		t.Fatal(err)
	}
	defer reader.Close()

	if _, err := PopulateFile(textFile("a.txt", "new"), optionsIn(dir, "")); err != nil {
		t.Fatal(err)
	}

	var read bytes.Buffer
	if _, err := read.ReadFrom(reader); err != nil || read.String() != "old" {
		t.Errorf("got %q, %v", read.String(), err)
	}

	expectContent(t, path, "new")
	expectNames(t, dir, "a.txt")
}

// An existing file keeps its mode, whatever the umask, and a new one gets the mode of any other new file.
func TestModes(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	path := filepath.Join(dir, "a.sh")
	writeTestFile(t, path, "old")

	const mode = 0o775
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}

	if _, err := PopulateFiles([]File{textFile("a.sh", "new"), textFile("b.txt", "new")}, optionsIn(dir, "")); err != nil {
		t.Fatal(err)
	}

	other, err := os.Create(filepath.Join(dir, "other.txt")) //nolint:gosec // A file of the test's directory
	if err != nil {
		t.Fatal(err)
	}
	defer other.Close()

	modeOf := func(name string) fs.FileMode {
		info, err := os.Stat(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}

		return info.Mode()
	}

	if modeOf("a.sh") != mode || modeOf("b.txt") != modeOf("other.txt") {
		t.Errorf("got %v and %v", modeOf("a.sh"), modeOf("b.txt"))
	}
}

// A link stays a link, and its target is written, also when it doesn't exist yet.
func TestWritesThroughLinks(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "real", "a.txt"), "old")
	symlinkTo(t, "real/a.txt", filepath.Join(dir, "a.txt"))
	symlinkTo(t, "../c.txt", filepath.Join(dir, "real", "b.txt"))
	symlinkTo(t, "real/b.txt", filepath.Join(dir, "b.txt"))

	if _, err := PopulateFiles([]File{textFile("a.txt", "new a"), textFile("b.txt", "new b")},
		optionsIn(dir, "")); err != nil {
		t.Fatal(err)
	}

	for link, want := range map[string]string{"a.txt": "real/a.txt", "b.txt": "real/b.txt"} {
		if target, err := os.Readlink(filepath.Join(dir, link)); err != nil || target != want {
			t.Errorf("%s: got %s, %v", link, target, err)
		}
	}

	expectContent(t, filepath.Join(dir, "real", "a.txt"), "new a")
	expectContent(t, filepath.Join(dir, "c.txt"), "new b")
}

// A device is written to rather than replaced.
func TestWritesToDevices(t *testing.T) {
	t.Parallel()

	if _, err := PopulateFile(textFile(os.DevNull, "new"), optionsIn("", "")); err != nil {
		t.Fatal(err)
	}

	if info, err := os.Stat(os.DevNull); err != nil || info.Mode()&fs.ModeCharDevice == 0 {
		t.Errorf("got %v, %v", info, err)
	}
}

// When one file can't be written, every file is left as it was.
func TestWriteErrorChangesNothing(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	options := optionsIn(dir, manifestName)

	if _, err := PopulateFiles([]File{textFile("a.txt", "old"), textFile("stale.txt", "stale")}, options); err != nil {
		t.Fatal(err)
	}

	manifest, err := os.ReadFile(filepath.Join(dir, manifestName)) //nolint:gosec // The test's own manifest
	if err != nil {
		t.Fatal(err)
	}

	// Its directory can't be created, as a link that leads nowhere is in the way
	symlinkTo(t, "missing/dir", filepath.Join(dir, "dir"))

	if _, err := PopulateFiles([]File{textFile("a.txt", "new"), textFile("dir/b.txt", "b")}, options); !errors.Is(
		err, fs.ErrExist) {
		t.Errorf("got %v", err)
	}

	expectContent(t, filepath.Join(dir, "a.txt"), "old")
	expectContent(t, filepath.Join(dir, "stale.txt"), "stale")
	expectContent(t, filepath.Join(dir, manifestName), string(manifest))
	expectNames(t, dir, "a.txt", "dir", manifestName, "stale.txt")
}

// A disk that fills up while writing leaves the file as it was, and nothing beside it.
//
//nolint:paralleltest // It swaps openFile
func TestFullDisk(t *testing.T) {
	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "a.txt"), "old")

	swap(t, &openFile, func(path string, flag int, mode fs.FileMode) (*os.File, error) {
		// The temporary file can be created, but not written to
		return os.OpenFile(path, flag&^os.O_WRONLY, mode) //nolint:gosec // A file of the test's directory
	})

	if _, err := PopulateFile(textFile("a.txt", "new"), optionsIn(dir, "")); err == nil ||
		!strings.HasPrefix(err.Error(), "writing "+filepath.Join(dir, "a.txt")) {
		t.Errorf("got %v", err)
	}

	expectContent(t, filepath.Join(dir, "a.txt"), "old")
	expectNames(t, dir, "a.txt")
}

// A file that is marked as read-only isn't replaced, though its directory would allow it.
//
//nolint:paralleltest // It swaps openFile
func TestReadOnlyFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "a.txt")
	writeTestFile(t, path, "old")

	swap(t, &openFile, func(opened string, flag int, mode fs.FileMode) (*os.File, error) {
		if opened == path {
			return nil, fs.ErrPermission
		}

		return os.OpenFile(opened, flag, mode) //nolint:gosec // A file of the test's directory
	})

	if _, err := PopulateFile(textFile("a.txt", "new"), optionsIn(dir, "")); !errors.Is(err, fs.ErrPermission) {
		t.Errorf("got %v", err)
	}

	expectContent(t, path, "old")
}

// A call that stops halfway leaves the manifest as it was, so the next run accepts what was written and finishes.
//
//nolint:paralleltest // It swaps renameFile
func TestFinishesOnNextRun(t *testing.T) {
	dir := t.TempDir()
	options := optionsIn(dir, manifestName)
	path := func(name string) string { return filepath.Join(dir, name) }

	if _, err := PopulateFiles([]File{
		textFile("a.txt", "old a"), textFile("b.txt", "old b"), textFile("stale.txt", "stale"),
	}, options); err != nil {
		t.Fatal(err)
	}

	manifest, err := os.ReadFile(path(manifestName))
	if err != nil {
		t.Fatal(err)
	}

	second := []File{textFile("a.txt", "new a"), textFile("b.txt", "new b")}

	t.Run("stops", func(t *testing.T) {
		swap(t, &renameFile, func(from, to string) error {
			if to == path("b.txt") {
				return syscall.EIO
			}

			return os.Rename(from, to)
		})

		if _, err := PopulateFiles(second, options); !errors.Is(err, syscall.EIO) {
			t.Errorf("got %v", err)
		}

		// Changes are made in order, so those after the failure are not
		expectContent(t, path("a.txt"), "new a")
		expectContent(t, path("b.txt"), "old b")
		expectContent(t, path("stale.txt"), "stale")
		expectContent(t, path(manifestName), string(manifest))
	})

	if _, err := PopulateFiles(second, options); err != nil {
		t.Fatal(err)
	}

	expectContent(t, path("b.txt"), "new b")
	expectNames(t, dir, "a.txt", "b.txt", manifestName)
}

// An existing file that can't be replaced is written in place.
//
//nolint:paralleltest // It swaps openFile and renameFile
func TestWritesInPlace(t *testing.T) {
	refuseCreate := func(path string, flag int, mode fs.FileMode) (*os.File, error) {
		// In a read-only directory
		if flag&os.O_CREATE != 0 {
			return nil, fs.ErrPermission
		}

		return os.OpenFile(path, flag, mode) //nolint:gosec // A file of the test's directory
	}
	// Mounted by itself in a container, or open in another program on Windows
	refuseRename := func(string, string) error { return syscall.EBUSY }

	for name, prepare := range map[string]func(t *testing.T){
		"read-only directory": func(t *testing.T) {
			t.Helper()
			swap(t, &openFile, refuseCreate)
		},
		"file in use": func(t *testing.T) {
			t.Helper()
			swap(t, &renameFile, refuseRename)
		},
	} {
		t.Run(name, func(t *testing.T) {
			dir := t.TempDir()
			writeTestFile(t, filepath.Join(dir, "a.txt"), "longer old content")
			prepare(t)

			if _, err := PopulateFile(textFile("a.txt", "new"), optionsIn(dir, "")); err != nil {
				t.Fatal(err)
			}

			expectContent(t, filepath.Join(dir, "a.txt"), "new")
			expectNames(t, dir, "a.txt")
		})
	}
}
