---
"xenever": patch
---

The README shows how to write `xs:anyType` with the builders, since `parse` knows it by its name alone, says that Standard Schema's `validate` returns a document's problems as issues but throws a schema value's errors, and lists the fields of schema errors and the `XeneverDocumentError` and `XeneverSchemaError` base classes. `XeneverUnsupportedError`'s JSDoc no longer gives substitution groups, which are supported, as its example, and the schema IR's JSDoc lists `types` among its getters.
