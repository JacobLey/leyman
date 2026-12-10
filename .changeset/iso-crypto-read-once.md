---
"iso-crypto": patch
---

Each property of an `InputText` object (`text` and `encoding`), a hash, an encryption and `deriveKey`'s options is read once, then checked, and only the value checked is used, on Node.js and in every browser. A getter that gave the check one value and the call another could make `decode` return a string typed as bytes, hash with a size other than the one checked, or encrypt with an unchecked mode, which threw whatever `node:crypto` or Web Crypto threw, and could make the browser build's `deriveKey` call Web Crypto with an algorithm other than PBKDF2 or HKDF.
