---
"xenever": patch
---

An anonymous `xs:restriction` with no facets is a type of its own, as in XSD, rather than its base built-in type: `loadXsd` gives it empty `facets` (generated files print `x.string({})`, or `{ ...x.integer(), facets: {} }` for the big integer types), and a simple type with empty `facets` has no name. So an `xsi:type` naming the base, or a built-in type derived from it, on an element of that type, or on one of a union with it as a member, is rejected, where it was accepted.
