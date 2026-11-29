package comparison

import (
	"testing"
)

// Writing the harness fails when a file can't be written: here a file is in the way of a directory, and a directory of
// a file.
func TestHarnessDirError(t *testing.T) {
	t.Parallel()

	for _, files := range []map[string][]byte{{"a": nil, "a/b": nil}, {".": nil}} {
		if _, err := harnessDir(files); err == nil {
			t.Errorf("expected an error for %v", files)
		}
	}
}
