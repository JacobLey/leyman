---
"xenever": patch
---

`xsi:nil` on an element a wildcard matches without a declaration is ignored, as XSD gives it a meaning only with an element declaration. It threw that the element is not nillable; the element is now validated as the type its `xsi:type` names, or as `xs:anyType`.
