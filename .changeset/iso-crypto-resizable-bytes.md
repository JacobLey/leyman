---
"iso-crypto": patch
---

Bytes backed by a resizable `ArrayBuffer` (one made with `maxByteLength`) throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. Web Crypto refused them with its own `TypeError`, as its buffer sources don't allow resizable buffers, while `node:crypto` used them, and functions that don't call Web Crypto, like `encode`, used them in both. The check works for a buffer from another realm, and for a view of fixed length on a resizable buffer. Copy the bytes to a new `Uint8Array` to pass them in. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
