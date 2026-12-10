---
"xenever": patch
---

An element of a complex type whose `types` getter returns a list of the whole `x.ComplexType` or `x.Type`, such as one typed `x.Type[]`, now infers that its value may be read as any type, with a `string` as `type` and loose attributes and content, besides the members of the specific types it lists. Before, a getter typed `x.Type[]` gave no `type`, and one typed `x.ComplexType[]` only the declared type's, though `parse` returns the name of whichever type the document chose. A getter whose type is inferred, or annotated with a tuple as generated files are, keeps the union of literal names. An element whose type is known only as `x.ComplexType` now infers loose attributes and content too, rather than none.
