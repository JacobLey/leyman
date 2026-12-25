# populate-files-go

## 0.6.0

- A manifest with merge conflicts, and the unsigned files it lists, are generated again without `Force`. An unsigned file that both sides list with different hashes is overwritten. Any other must still match its hash. `PopulateFile` keeps the entries of other files, and one that both sides don't list the same is recorded as out of date, to be generated next. Before, a manifest with conflicts was refused as invalid.

## 0.5.0

- A signed file with merge conflicts is generated again, without `Force`, if both sides are signed. Its manual sections are kept, unless one differs between the sides: that fails with the new `OwnershipConflictedSection`, and writes nothing. Before, it was refused as malformed.

## 0.4.0

- **Breaking:** files are only written with `Write: true`. A call without it writes nothing, and fails with a `*CheckError` when a file is out of date, as the TypeScript package now does. Add `Write: true` to a call that should write. `Write` replaces `Check`: drop `Check: true`, and turn `Check: isCI` into `Write: !isCI`.
- **Breaking:** `DryRun` only previews: it reports what would be written, neither writing nor failing. For a call that had both `Check` and `DryRun`, which failed on a file out of date, drop both.
- The error of a check ends with how to write the files. An `Outdated` file prints as its own message, without that.

## 0.3.0

- Files are replaced rather than written over: new content goes to a temporary file beside each file, which is then renamed into place. A full disk or a file that can't be written leaves every file as it was, and a killed process can't leave half of one, which the next run refused as edited. A file keeps its mode, and a symbolic link stays a link.
- The manifest is written after every other file, and stale files are removed after the new ones are written rather than before.
- Signed files use [generated-signature 0.2.0](../../../tools/generated-signature/go/CHANGELOG.md#020): `.mdx` files get an MDX comment, more file types can be signed, and the signature line goes after Dockerfile directives, a CSS `@charset` and a byte order mark. Files already signed are still recognized.
- An existing file that has CRLF line breaks where text content has LF is up to date, so a check passes in a checkout with `core.autocrlf`. The same goes for the manifest.
- A file at the path of the `Manifest` fails with `ErrDuplicateFile`. Both were written to it.
- `Clean` fails with `ErrManifest`, removing nothing, when the manifest lists a file to remove that is outside of both its own directory and the target directory, by its path or through a link. `Force` doesn't get past it. It removed any file the manifest named, so a bad merge or a pull request could have a run delete a file anywhere. If an earlier run wrote the file, remove it and its entry by hand.

## 0.2.0

- **Breaking:** `Clean` without a `Manifest` fails with `ErrInvalidOptions`, rather than removing every file in the target directory that isn't generated (with an empty `TargetDir`, the whole working directory). Add a `Manifest`, so `Clean` only removes files an earlier run wrote, or set `UnsafeCleanUnlisted: true` to keep the old behaviour. `UnsafeCleanUnlisted` without `Clean`, or with a `Manifest`, also fails with `ErrInvalidOptions`.
- The `OwnershipNotOwned` error message fits both of its causes: `File <path> exists but is not marked as generated (not signed)` for a signed file, and `(not listed in the manifest)` for an unsigned file with a manifest. It read "exists but is not signed, so it may not be generated" for both.

## 0.1.1

- Stale files are removed and reported in UTF-16 code unit order of their paths, with or without a manifest, as the TypeScript package now does. Without a manifest they were in depth-first order, and with one in byte order, which differs for characters beyond U+FFFF.
- A manifest listing one file by two paths (like `a.json` and `./a.json`) fails with `ErrManifest`, naming both, rather than using either entry at random.

## 0.1.0

- First release: the Go implementation of populate-files, held to the same test vectors as the TypeScript package.
