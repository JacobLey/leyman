---
"xenever": patch
---

A schema whose target namespace is the XML Schema namespace loads when it defines `anyType` with exactly the built-in type's content (mixed, with a lax wildcard of any element and a lax wildcard of any attribute), which then is `xs:anyType`. It threw `XeneverInvalidSchemaError` saying the type was listed twice. Types such a schema defines besides the built-in ones can be referred to, where they threw that they are not built-in types, and an `xs:import` of the XML Schema namespace from a local file or a catalog entry loads that file like any other, where it was skipped. An import from a remote location without a catalog entry, the normative schema for schemas, is still skipped, as its types are built in.
