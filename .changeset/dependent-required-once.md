---
"genever": patch
---

A `dependentRequired` (or array `dependencies`) that names a property twice, such as `{ "a": ["b", "b"] }`, requires it once, as `required` does, where the property was written twice, which TypeScript rejects as a duplicate identifier.
