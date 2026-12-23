---
"load-populate-files": major
---

A field of an entry other than `filePath`, `content`, `signed` and `manifestInputs` fails with a `LoadPopulateFilesError` that names the entry and the field. It used to be ignored, so `sign: true` in place of `signed: true` wrote an unsigned file, which later runs overwrote with any edits in it. Correct the field's name, or remove it.
