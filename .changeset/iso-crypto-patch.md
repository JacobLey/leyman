---
"iso-crypto": patch
---

- `Uint8ArrayBuffer`, the bytes every function takes and returns, is now `Uint8Array<ArrayBuffer>`, so outputs, sliced or not, pass back in as inputs: `encode(hashed.subarray(0, 4))` type-checks.
- `decodeObject` and `encodeObject` accept an object typed by an `interface`, and keep its optional properties optional.
- In the browser, `eccEncrypt` and `eccDecrypt` check that an uncompressed public key is on the curve, and refuse one that isn't with a `DataError`, as Node.js does.
- In the browser, `eccEncrypt` and `eccDecrypt` accept a private key without its leading zero bytes (or with extra ones), as on Node.js.
- In the browser, `generateEccPublicKey`, `eccEncrypt` and `eccDecrypt` throw a `RangeError` for a private key outside the curve's range, as on Node.js.
- `deriveKey` throws a `RangeError` on both builds for a `size` that isn't a positive multiple of 8 or exceeds 255 HKDF hash blocks, and for `iterations` that aren't an integer from 1 to 2,147,483,647.
- `randomBytes` rejects with the same `RangeError` on both builds for a `size` below 0, above 2,147,483,647 or `NaN`.
