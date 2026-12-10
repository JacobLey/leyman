---
"iso-crypto": patch
---

A `Uint8Array` passed as `InputText` is read by its internal slots, as Node.js and Web Crypto read it, and not by properties the caller can redefine on it or on a subclass, such as `byteLength`. A public key with a `byteLength` of its own used to skip the browser build's check that an uncompressed key is a point on the curve, which guards against an invalid curve attack, and Web Crypto then used the key's real bytes. Functions that return bytes they were given, such as `decode`, `hash` with `raw` and `compressEccPublicKey` of a key already compressed, return a new `Uint8Array` on the same memory, rather than the object passed in.
