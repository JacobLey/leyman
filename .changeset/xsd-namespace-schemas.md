---
"xenever": patch
---

A schema whose target namespace is the XML Schema namespace loads when it defines `anyType` as the schema for schemas does (mixed, with a lax wildcard of any element and a lax wildcard of any attribute), which then is `xs:anyType`. It threw `XeneverInvalidSchemaError` saying the type was listed twice. Types such a schema defines besides the built-in ones can be referred to, where they threw that they are not built-in types.
