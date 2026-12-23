---
"iso-crypto": major
---

`encrypt`, `decrypt` and `deriveKey` refuse an empty `secret` with an `IsoCryptoInputError`, as `hmac` always did. Code such as `secret: process.env.KEY ?? ''` used to encrypt with a key that anyone can compute wherever `KEY` wasn't set, and nothing said so.

You are affected if a secret is empty somewhere, which may be only in one environment. What was encrypted there can be read by anyone. The new option `unsafeEmptySecret: true`, on all three, accepts an empty secret as before, so you can read that data and encrypt it again with a real one.
