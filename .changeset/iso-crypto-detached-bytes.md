---
"iso-crypto": patch
---

Bytes backed by a detached `ArrayBuffer`, one whose memory was transferred away (by `postMessage`, `structuredClone` or `ArrayBuffer.prototype.transfer`), throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) with the same message on Node.js and in every browser, wherever they are passed as `InputText`. `node:crypto` and Web Crypto read them as empty, so `hash` returned the hash of no bytes, while `encode` threw the engine's own `TypeError`. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any input outside its type.
