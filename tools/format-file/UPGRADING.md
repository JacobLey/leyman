# Upgrading format-file

## 2.0

Version 1 tried the next formatter whenever one failed, and resolved even if all of them failed. Biome writes the files it can before it exits with an error, so one syntax error had Prettier reformat the whole batch in its own style. A file the project excluded with Biome's `files.includes` was formatted by Prettier instead.

Version 2 runs only the most preferred formatter, leaves ignored and unsupported files unchanged, and rejects with a `FormatFileError` when the formatter fails. To keep formatting best-effort, catch the error. Passing `unsafeFallback: true` restores the old behavior exactly, including leaving content unchanged when the `formatter` named isn't installed, but it is not recommended.
