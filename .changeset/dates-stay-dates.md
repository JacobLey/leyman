---
"juniper": patch
---

`serializeSpec` keeps instances of classes in the document as they are, such as a `Date` in an extension. They became `{}`.
