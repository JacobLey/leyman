---
"xenever": patch
---

An element of a complex type whose `types` getter is typed `x.Type[]` now infers the `type` its value has, as one typed `x.ComplexType[]` or a tuple already did. Before, the value was typed without `type`, though `parse` returned one.
