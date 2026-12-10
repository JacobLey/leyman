---
"genever": patch
---

Strict mode fails on `minProperties` more than the properties of an object closed by any `additionalProperties` no value is valid for, such as `{ "not": {} }`, or by `unevaluatedProperties: false` (or `{ "not": {} }`) without `allOf` members or a `$ref`, where it only recognised `additionalProperties: false`. Without strict mode, the type is `never`, as no value is valid. As whether the object is closed is known once its `propertyNames` and `additionalProperties` are read, a mistake in either is now reported first.
