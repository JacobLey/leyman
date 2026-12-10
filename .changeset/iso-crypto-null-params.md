---
"iso-crypto": patch
---

Params or options that aren't an object, such as `null`, a string or an array (of any realm), throw an `IsoCryptoInputError` (or reject with one, from a function that returns a promise) naming the function and parameter, e.g. `encrypt's options must be an object or undefined`, with the same message on Node.js and in every browser. `null` used to throw JavaScript's own `TypeError`, worded differently by each engine, a primitive was read as having no properties, and an array as having properties named by index, so `decodeObject(['aa'], 'hex')` returned `{ 0: … }`. This covers `params` and `options` of `encrypt`, `decrypt`, `eccEncrypt`, `eccDecrypt`, `hmac`, `verifyHmac` and `deriveKey`, and `obj` of `decodeObject` and `encodeObject`. Options of `undefined` are still no options. `iso-crypto/unsafe-legacy-errors` throws a `TypeError`, as for any option outside its type.
