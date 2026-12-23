---
"iso-crypto": major
---

What another party sent is never an `IsoCryptoInputError`. A mistake in your own code is one, and a message or signature that is wrong in any way is a failed decryption or `false`:

- `verifyHmac` and `verifyEd25519` resolve `false` for a signature whose text isn't valid in its encoding, such as hex with other characters. They used to throw, so checking a webhook took a `catch` as well.
- `decrypt`, `eccDecrypt` and `open` reject with an `IsoCryptoDecryptionError` for `encrypted`, `iv` or `sealed` whose text isn't valid in its encoding, and for an `iv` of the wrong size.

You are affected if you catch those errors, as to answer 400 for a malformed signature. Nothing throws there now, so call `decode` on the text first, which does. Input of the wrong type, an unknown encoding, and problems with your own secret, key or options are an `IsoCryptoInputError` as before. `iso-crypto/unsafe-legacy-errors` still throws iso-crypto 3's errors for what iso-crypto 3 refused.
