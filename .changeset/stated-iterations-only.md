---
"iso-crypto": major
---

`deriveKey` with PBKDF2 needs `iterations`, in the types and at run time. PBKDF2 is still the default algorithm, so `deriveKey({ secret, salt })` without options rejects with an `IsoCryptoInputError` too. HKDF is unaffected.

You need the same number to derive the same key again, so it belongs beside the salt in what you store. A default hid that, and could never be raised without changing everyone's keys.

You are affected if you derive a key with PBKDF2 and don't pass `iterations`. Pass `600_000` for the same keys as before, whatever the `hash`.
