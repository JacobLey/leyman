---
"populate-files": minor
---

- A `check` failure for a changed file shows the first differing line, as expected and found, e.g. `Reason: content-changed (line 3: expected "  \"b\": 2,", found "  \"b\": 3,")`. `PopulateFilesCheckError`'s `files` carry it as `difference`.
- Object content is written as JSON indented by 2 spaces with a trailing newline, then formatted with Biome or Prettier if installed. Files written from objects without a formatter change once, and `check` reports them until rewritten.
