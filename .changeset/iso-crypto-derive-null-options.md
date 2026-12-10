---
"iso-crypto": patch
---

`deriveKey` throws an `IsoCryptoInputError` for any option of `null`, on Node.js and in every browser, whatever the algorithm, like any other option outside its type. It used to take a `hash` or `info` of `null` as the default, SHA256 and no info, where every other option is defaulted only when it is `undefined` or left out, as these still are. An option the algorithm doesn't use, `iterations` under HKDF or `info` under PBKDF2, is now checked against its type too, where it used to be ignored whatever its value, so a mistake in it no longer goes unnoticed. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for a `hash` or `info` outside its type, and a `RangeError` for a `size` or `iterations` outside it, as for any other such value.
