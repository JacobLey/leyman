---
"iso-crypto": patch
---

Bytes backed by a `SharedArrayBuffer`, which `Uint8Array<ArrayBuffer>` already excludes, throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. Web Crypto refused them with its own `TypeError` while `node:crypto` used them, and functions that don't call Web Crypto, like `encode`, used them in both. The check works for a `SharedArrayBuffer` from another realm, and on pages that don't define the global `SharedArrayBuffer`. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
