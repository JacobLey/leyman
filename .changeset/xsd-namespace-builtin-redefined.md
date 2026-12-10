---
"xenever": patch
---

A schema whose target namespace is the XML Schema namespace throws `XeneverUnsupportedError` when it defines a built-in type other than `anyType`, as the normative schema for schemas does, since redefining built-in types isn't supported. It throws `XeneverInvalidSchemaError` when it defines `anyType` with other content than the built-in type's, or with a `final` or `block` of its own, as every schema already has `xs:anyType` and XSD forbids two type definitions of one name. It loaded a second type of that name, which an `xsi:type` could select instead of the built-in one.
