---
"xenever": patch
---

A schema whose target namespace is the XML Schema namespace throws `XeneverInvalidSchemaError` when it defines a built-in type other than `anyType`, or `anyType` with other content, as every schema already has them and XSD forbids two type definitions of one name. It loaded a second type of that name, which an `xsi:type` could select instead of the built-in one.
