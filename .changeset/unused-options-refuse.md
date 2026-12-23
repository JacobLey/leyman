---
"iso-crypto": major
---

`deriveKey` refuses `info` with PBKDF2, and `iterations` with HKDF, with an `IsoCryptoInputError`. It ignored them, so with PBKDF2 `info: 'a'` and `info: 'b'` gave the same key, where you'd expect two. The types refuse them too. `undefined` still means that the option is left out.

You are affected if you pass one of them with the other algorithm. PBKDF2 is the default, so that includes `info` without an `algorithm`. Leave the option out, and `deriveKey` returns the same key as before.
