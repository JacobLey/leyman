package populatefiles

import (
	"crypto/rand"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// Modes of what is written, before the umask: as readable as any other file, like Node.js writes them.
const (
	dirMode  = 0o777
	fileMode = 0o666
)

// Changes to files, swapped by tests: nothing else makes them fail for root, which tests run as in CI.
//
//nolint:gochecknoglobals // Swapped only by tests
var (
	openFile   = os.OpenFile
	removeFile = os.Remove
	renameFile = os.Rename
)

// A staged change is ready to be made: whatever can fail early already has.
type staged struct {
	commit func() error
	// temporary is the path of the file holding the new content until commit, or empty without one.
	temporary string
}

// resolveLinks follows a symbolic link to the file to write, so the link stays a link. The file needn't exist.
func resolveLinks(path string) string {
	resolved, err := filepath.EvalSymlinks(path)
	if err == nil {
		return resolved
	}

	target, linkErr := os.Readlink(path)
	if linkErr != nil || !errors.Is(err, fs.ErrNotExist) {
		return path
	}

	// A link to a file that doesn't exist yet, maybe through another link. The path isn't cleaned, as a ".." in it is
	// the parent of where its directory leads
	if !filepath.IsAbs(target) {
		target = filepath.Dir(path) + string(filepath.Separator) + target
	}

	return resolveLinks(target)
}

// errSharingViolation is Windows' ERROR_SHARING_VIOLATION. The same number is EPIPE elsewhere, which neither creating nor
// renaming a file gives.
const errSharingViolation = syscall.Errno(32)

// isRefused is whether the system won't put a new file in place of an existing one, though it may allow writing to that
// one: its directory is read-only, a container mounts the file by itself, or on Windows another program has it open.
func isRefused(err error) bool {
	return errors.Is(err, fs.ErrPermission) || errors.Is(err, syscall.EBUSY) || errors.Is(err, syscall.EROFS) ||
		errors.Is(err, errSharingViolation)
}

// writeTo opens a file, and writes content to it.
func writeTo(path string, content []byte, flag int, mode fs.FileMode) error {
	file, err := openFile(path, flag, mode)
	if err != nil {
		return err
	}

	_, err = file.Write(content)

	return errors.Join(err, file.Close())
}

// createBeside writes content to a new temporary file in a file's directory, with the mode of the existing file, if
// there is one. It leaves no file behind when it fails.
func createBeside(target string, content []byte, existing fs.FileInfo) (string, error) {
	temporary := filepath.Join(filepath.Dir(target), ".populate-files-"+rand.Text()+".tmp")

	mode := fs.FileMode(fileMode)
	if existing != nil {
		mode = existing.Mode()
	}

	err := writeTo(temporary, content, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err == nil && existing != nil {
		// The mode it was created with had the umask applied
		err = os.Chmod(temporary, mode)
	}

	if err != nil {
		_ = os.Remove(temporary)

		return "", err //nolint:wrapcheck // Wrapped by stage
	}

	return temporary, nil
}

// stageWrite writes a file's content to a temporary file beside it, to be renamed into place. It falls back to writing
// the file itself where it can't be replaced: something other than a regular file (such as /dev/stdout), or an existing
// file whose replacement is refused (see isRefused). When it fails, nothing is left behind but the file's directory.
func stageWrite(path string, content []byte) (staged, error) {
	target := resolveLinks(path)
	inPlace := func() error { return writeTo(target, content, os.O_WRONLY|os.O_TRUNC, 0) }

	existing, err := os.Stat(target)
	if err != nil {
		// It doesn't exist, or creating a file says what is wrong
		existing = nil
	} else {
		if !existing.Mode().IsRegular() {
			return staged{commit: inPlace, temporary: ""}, nil
		}

		// Renaming would replace a file that is marked as read-only
		if err := writeTo(target, nil, os.O_WRONLY, 0); err != nil {
			return staged{}, err
		}
	}

	temporary, err := createBeside(target, content, existing)
	if err != nil {
		if existing != nil && isRefused(err) {
			return staged{commit: inPlace, temporary: ""}, nil
		}

		return staged{}, err
	}

	return staged{
		commit: func() error {
			err := renameFile(temporary, target)
			if err != nil && isRefused(err) {
				return inPlace()
			}

			return err
		},
		temporary: temporary,
	}, nil
}

// stage makes a plan's change ready.
func stage(planned plan) (staged, error) {
	path := planned.result.Path

	if planned.result.Reason == ReasonStaleFile {
		return staged{commit: func() error {
			if err := removeFile(path); err != nil {
				return fmt.Errorf("removing %s: %w", path, err)
			}

			return nil
		}, temporary: ""}, nil
	}

	if err := os.MkdirAll(filepath.Dir(path), dirMode); err != nil {
		return staged{}, fmt.Errorf("creating the directory of %s: %w", path, err)
	}

	change, err := stageWrite(path, planned.content)
	if err != nil {
		return staged{}, fmt.Errorf("writing %s: %w", path, err)
	}

	return staged{commit: func() error {
		if err := change.commit(); err != nil {
			return fmt.Errorf("writing %s: %w", path, err)
		}

		return nil
	}, temporary: change.temporary}, nil
}

// manifestLast is the plans, with the manifest (if there is one) moved to the end.
func manifestLast(plans []plan, manifestPath string) []plan {
	ordered := make([]plan, 0, len(plans))

	var manifest []plan

	for _, planned := range plans {
		if planned.result.Path == manifestPath {
			manifest = append(manifest, planned)
		} else {
			ordered = append(ordered, planned)
		}
	}

	return append(ordered, manifest...)
}

// stageAll makes the changes of the updated plans ready, stopping at the first that fails.
func stageAll(plans []plan) ([]staged, error) {
	changes := make([]staged, 0, len(plans))

	for _, planned := range plans {
		if !planned.result.Updated {
			continue
		}

		change, err := stage(planned)
		if err != nil {
			return changes, err
		}

		changes = append(changes, change)
	}

	return changes, nil
}

// discard removes the temporary files that weren't renamed.
func discard(changes []staged) {
	for _, change := range changes {
		if change.temporary != "" {
			_ = os.Remove(change.temporary)
		}
	}
}

// apply writes the updated files and removes the stale ones, in order, and writes the manifest (if there is one) last:
// stopping halfway then leaves content the manifest doesn't list yet, which the next run accepts as it is what it would
// write, while a manifest ahead of its files would have it refuse them as edited.
//
// All new content is first written to temporary files beside the files it is for, so running out of space, or a file
// that can't be written, leaves every file as it was. Each file is then replaced by renaming, so at any time it holds
// either its old content or its new content, even if the process is killed, and a program reading it never sees part of
// one. Files keep their mode, and symbolic links stay links.
func apply(plans []plan, manifestPath string) error {
	changes, err := stageAll(manifestLast(plans, manifestPath))

	defer discard(changes)

	if err != nil {
		return err
	}

	for _, change := range changes {
		if err := change.commit(); err != nil {
			return err
		}
	}

	return nil
}
