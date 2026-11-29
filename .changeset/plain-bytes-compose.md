---
"iso-crypto": patch
---

Outputs pass back in as inputs, sliced or not. `Uint8ArrayBuffer`, the bytes every function returns and takes, is now `Uint8Array<ArrayBuffer>`. It was an intersection whose `subarray()` returned a plain `Uint8Array`, which inputs refuse, so `encode(hashed.subarray(0, 4))` was a type error.

`decodeObject` and `encodeObject` accept an object typed by an `interface`, not only a `type` alias, and keep its optional properties optional. The README documents their `encoding` argument, and its examples now compile under strict TypeScript: they annotated outputs as a plain `Uint8Array`, which inputs refuse, where `Uint8Array<ArrayBuffer>` is accepted.
