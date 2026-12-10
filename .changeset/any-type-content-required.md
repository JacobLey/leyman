---
"xenever": patch
---

A complex type named `anyType` in the XML Schema namespace without the shape XSD 1.0 gives `xs:anyType` (not abstract, `mixed: true`, a lax attribute wildcard as its only attribute, and a sequence of one lax element wildcard with `minOccurs: 0` and `maxOccurs: 'unbounded'`, neither wildcard limited to namespaces) throws `XeneverInvalidSchemaError`, as a schema of the XML Schema namespace that defines `anyType` otherwise does in `loadXsd`. An abstract one, which failed every element it was given, now throws when the schema is first used. `parse` reads such a type as `xs:anyType`, so an element of it with an `xsi:type` was validated as the type named, then read back without its text or elements.
