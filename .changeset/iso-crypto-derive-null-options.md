---
"iso-crypto": patch
---

`deriveKey` throws an `IsoCryptoInputError` for a `hash` or `info` of `null`, on Node.js and in every browser, like any other option outside its type. It used to take `null` as the default, SHA256 and no info, where every other option is defaulted only when it is `undefined` or left out, as these still are. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`.
