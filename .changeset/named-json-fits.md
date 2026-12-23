---
"format-file": minor
"populate-files": patch
---

`formatText` takes a `fileName`, for text that is formatted by its whole name rather than its extension. Biome writes every array in a `package.json` on several lines, so `{ fileName: 'package.json' }` gives what `biome format package.json` does.

populate-files uses it for object content, so a generated `package.json` passes the project's own format check. It was formatted like any other JSON file, and then either `biome format` or `check` failed.
