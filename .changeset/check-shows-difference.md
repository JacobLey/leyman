---
"populate-files": minor
---

A `check` failure for a changed file now says where it differs: `Reason: content-changed (line 3: expected "  \"b\": 2,", found "  \"b\": 3,")`, the first differing line as it would be written and as it is, quoted as JSON and cut to 60 characters. `PopulateFilesCheckError`'s `files` carry the same text as `difference`.
