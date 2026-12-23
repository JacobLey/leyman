---
"xenever": minor
---

`parseNode(node, element)` reads an element a wildcard kept as an `x.XmlNode` against its declaration, and returns a typed value, as `parse` does for a document. Until now the payload of an envelope, such as a SOAP body, could be validated but only read untyped.

An `x.XmlNode` now has a `location`: the `line`, `column` and `offset` of its start tag, and its `path`. Values compared with a whole node in tests need it too.
