---
"iso-crypto": major
---

Every failure throws iso-crypto's own `IsoCryptoInputError` or `IsoCryptoDecryptionError`, both extending `IsoCryptoError`, with the same class and message on Node.js and in every browser. It used to throw whatever `node:crypto` or Web Crypto threw, which is now the `cause`. Encrypted data is unaffected.

To migrate, check for the new classes, or import from `iso-crypto/unsafe-legacy-errors` to keep iso-crypto 3's errors for now. See the README's [Upgrading to 4.0](https://github.com/JacobLey/leyman/tree/main/tools/iso-crypto#upgrading-to-40) section.
