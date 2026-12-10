---
"iso-crypto": patch
---

Bytes backed by a `SharedArrayBuffer`, which `Uint8Array<ArrayBuffer>` already excludes, throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. Web Crypto refused them with its own `TypeError` while `node:crypto` used them, and functions that don't call Web Crypto, like `encode`, used them in both. The check reads the bytes' internal slots, as Node.js and Web Crypto do, rather than properties the caller can redefine, so it catches a `SharedArrayBuffer` from another realm, one that names itself an `ArrayBuffer` with `Symbol.toStringTag`, and bytes with a `buffer` property or getter of their own, and it accepts an `ArrayBuffer` that names itself a `SharedArrayBuffer`. It works on pages that don't define the global `SharedArrayBuffer`. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
