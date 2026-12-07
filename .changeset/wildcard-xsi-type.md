---
"xenever": minor
---

`xsi:type` on an element a lax or strict wildcard matched without a declaration is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, which satisfies even a strict wildcard, and is kept as an `XmlNode` all the same. It may name one of the wildcard's new `types`, or a built-in type, and `xs:anyType` validates nothing. `loadXsd` gives each lax or strict wildcard the schema set's named types that aren't abstract as its `types`. No document makes `parse` throw `XeneverUnsupportedError` any more.
