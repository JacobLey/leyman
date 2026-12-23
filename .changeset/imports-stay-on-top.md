---
"juniper": patch
---

The ESLint rule `juniper/top-level-schema` also reports `importedSchema()`, `standardSchema()` and `ImportedSchema.create()` inside functions. Each call copies the document and rewrites its references.
