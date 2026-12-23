---
"iso-crypto": major
---

AES-CBC and AES-CTR need a key that fits, as AES-GCM always did. With `hash: 'raw'`, `encrypt` took a secret of any size: a key of 1 byte was filled up with zeros, which makes it easy to guess, and the first bytes of a key that was too long were dropped. A SHA1 hash was filled up for AES-192 and AES-256 too. `encrypt` and `decrypt` now throw an `IsoCryptoInputError` for each.

You are affected if you pass CBC or CTR as the `encryption`, together with `hash: 'raw'` and a secret that isn't exactly the key's size, or with SHA1. The default encryption is GCM, and the default hash fits every key.

The new option `unsafeFitKey: true` fits the key as before, to read data that was encrypted with one. GCM refuses it. `eccEncrypt` and `eccDecrypt` work as they did, without an option.
