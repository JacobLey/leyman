---
"iso-crypto": patch
---

- `encode` to `utf8` keeps a leading byte order mark. It was dropped, so text starting with one didn't come back from `decrypt` as it was encrypted.
- `decode` ignores ASCII whitespace in base64 and base64url wherever it is. Whether text with some was accepted used to depend on its length.
- `decodeObject` and `encodeObject` keep a `__proto__` key as a property, where it set the result's prototype.
