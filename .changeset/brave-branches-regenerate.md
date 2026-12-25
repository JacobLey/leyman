---
"populate-files": minor
---

A signed file with merge conflicts is generated again, without `force`, if both sides are signed. Its manual sections are kept, unless one differs between the sides: that fails with a `PopulateFilesOwnershipError` of the new reason `'conflicted-section'`, and writes nothing. Before, it was refused as malformed.
