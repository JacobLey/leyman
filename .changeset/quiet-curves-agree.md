---
"iso-crypto": patch
---

The browser build now matches the Node.js build on inputs it used to accept. `generateEccPublicKey` throws a `RangeError` for a private key outside the curve's range (0, the curve's order or above), where it returned the public key of a different private key. `eccEncrypt` and `eccDecrypt` reject such a key too.

`deriveKey` throws a `RangeError` on both builds for a `size` that isn't a positive multiple of 8, or `iterations` that aren't a positive integer. A size of 0 returned an empty key in the browser, and fractional iterations were rounded down.
