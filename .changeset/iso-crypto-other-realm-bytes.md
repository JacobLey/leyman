---
"iso-crypto": patch
---

A `Uint8Array` from another realm, such as an iframe or a `node:vm` context, is accepted as `InputText` on Node.js and in every browser, and read like one of the caller's own. It used to throw an `IsoCryptoInputError` saying the input wasn't text, because the check used `instanceof Uint8Array`, which only matches the realm iso-crypto runs in. Other typed arrays, such as a `Uint8ClampedArray`, and objects that only name themselves a `Uint8Array`, are still refused.
