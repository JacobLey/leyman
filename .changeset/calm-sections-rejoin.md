---
"generated-signature": minor
---

`mergeSections()` takes an existing file with merge conflicts, as Git leaves them. It keeps each manual section that is the same on both sides, or that only one side has. The new `conflicts` of its result lists the ids of those that differ, for which the text has the generated body: check it before writing, as you do `orphans`.
