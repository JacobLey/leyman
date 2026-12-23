---
"iso-crypto": major
---

Base64 has to be padded right, or not at all, and have no bits set beyond its last whole byte. Both used to be ignored, so `q8E=`, `q8E` and `q8F===` were all the same two bytes. That is a problem where the text itself is compared or stored, such as a token. Now `q8E=` and `q8E` are accepted, and `q8F===` throws an `IsoCryptoInputError`. Whitespace, and either alphabet as `base64` or `base64url`, are accepted as before.

Everything `encode` wrote, in any version, is still accepted. You are affected if you read base64 from another system that pads it wrongly, or text that was cut short or edited by hand. It may be only some of it, so tests can miss this. Every function that takes text refuses it, whether it is data, a key or a signature (which then doesn't match).

The new encoding `'unsafe-loose-base64'` reads it as the same bytes as before. It is only for input, so `encode` and `encodeObject` refuse it. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for what is now refused.
