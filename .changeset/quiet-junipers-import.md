---
"juniper": minor
---

Add `standardSchema(source, name, options?)` and `importedSchema<T>(document, name)`, which use a schema from another library (Zod and anything else implementing Standard JSON Schema, or a plain draft 2020-12 document such as TypeBox's) inside Juniper schemas. Every schema the document references is hoisted into a definition named after the import and its `$ref`s are rewritten, so recursive and `$id`-relative references keep working once nested, including through `components()` and a custom `definitionsPath`. A reference that can't be kept correct throws, naming its JSON Pointer.
