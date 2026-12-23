# populate-files-go

Go implementation of [populate-files](../ts/), tested against the shared [test vectors](../test-vectors/).

```sh
go get github.com/JacobLey/leyman/apps/populate-files/go@latest
```

It needs Go 1.24 or later. Versions are listed in the [changelog](./CHANGELOG.md).

It writes generated files and keeps them in sync, with the same rules as the TypeScript package. A check fails on files that are out of date, signed files keep their manual sections and refuse to overwrite hand edits, and a manifest records the generated files so stale ones can be cleaned. It signs with the [Go implementation of generated-signature](../../../tools/generated-signature/go/), so the files and manifests it writes are read the same way by the TypeScript tools.

```go
import populatefiles "github.com/JacobLey/leyman/apps/populate-files/go"

results, err := populatefiles.PopulateFiles([]populatefiles.File{
    {Path: "types.go", Content: []byte(source), Signed: true},
}, populatefiles.Options{TargetDir: "gen", Manifest: "gen/manifest.json", Clean: true, Write: true})
```

Files are only written with `Write: true`. Without it, a call writes nothing, and fails when a file is out of date, wherever it runs. So a generator's command takes a flag to write, and CI runs it without the flag. `DryRun: true` neither writes nor fails, even with `Write`: its results say what would be written.

`PopulateFile` checks or writes one file, keeping the manifest's other entries. `PopulateFiles` checks or writes a set of files, and its manifest lists exactly those. Each call reads the manifest and writes it back whole, so two calls (or processes) that write the same manifest at once lose each other's entries: write those files in one `PopulateFiles` call, or one after another. Errors match with `errors.Is`: `ErrCheck` (a `*CheckError` listing the outdated files), `ErrOwnership` (an `*OwnershipError` with its `Reason`), `ErrDuplicateFile` and `ErrInvalidOptions` (such as `Clean` without a `Manifest`), plus generatedsignature's errors for malformed content or manifests.

Every file is decided before any is written or removed, so a failed check or a refused edit changes nothing. New content is then written to temporary files beside the files it is for, which are renamed into place, so a full disk leaves every file as it was, and a file holds either its old content or its new content at any time. The manifest is written last, so running a call that stopped halfway again finishes it. A file keeps its mode, a symbolic link stays a link, and a file that can't be replaced, such as one a container mounts by itself, is written in place.

Compared to the TypeScript package:

- Content is bytes, and nothing is formatted. An existing file that has CRLF line breaks where the content has LF is up to date, as in TypeScript, when the content is valid UTF-8. The caller writes JSON content as it should appear, and manifests are written as `generatedsignature.SerializeManifest` writes them, so a project that formats its manifest with Biome or Prettier sees a different layout (the same entries).
- `Write: true` is TypeScript's `check: false`, and a call that sets neither `Write` nor `DryRun` checks, as TypeScript's default does. There is no `unsafeCheckInCi`.

`Clean` needs a `Manifest`, so it only removes files that an earlier run wrote. Before 0.2.0 it removed every other file in the target directory without one; `UnsafeCleanUnlisted: true` still does that, for a directory that holds nothing but generated files. A listed file to remove that is outside of both the manifest's directory and `TargetDir`, or that a link leads out to, fails with `ErrManifest`, naming the entry, and nothing is removed, even with `Force`: a merge or a pull request can change a manifest, so it can't point anywhere.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/populate-files-go:verify
```

It has no `package.json`. generated-signature is a Go dependency. `go.mod` requires its module, with a `replace` pointing at the workspace copy, and Nx (through the gonx plugin) infers the dependency from the import. The tests read the [test vectors](../test-vectors/) by path, an implicit dependency in `project.json`, so `go test ./...` also works directly.
