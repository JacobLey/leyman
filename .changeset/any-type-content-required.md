---
"xenever": patch
---

A complex type named `anyType` in the XML Schema namespace without `xs:anyType`'s content (`mixed: true`, an attribute wildcard as its only attribute, and one element wildcard with `minOccurs: 0` and `maxOccurs: 'unbounded'`, neither limited to namespaces) throws `XeneverInvalidSchemaError`. `parse` reads such a type as `xs:anyType`, so an element of it with an `xsi:type` was validated as the type named, then read back without its text or elements.
