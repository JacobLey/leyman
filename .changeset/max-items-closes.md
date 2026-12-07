---
"genever": patch
---

An array whose `maxItems` allows no items beyond its `prefixItems` has no rest: `{ "prefixItems": [{ "type": "string" }], "items": { "type": "number" }, "maxItems": 1 }` is `[string?]`, where it was `[string?, ...number[]]`, and `{ "items": { "type": "number" }, "maxItems": 0 }` is `[]`, where it was `number[]`. A `maxItems` below the number of prefix items already left the rest out.
