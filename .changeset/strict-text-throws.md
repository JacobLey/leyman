---
"iso-crypto": major
---

Text and bytes have to be valid UTF-8. Text with a lone surrogate (half of an emoji, left behind when a string is cut in the middle of one) was read with U+FFFD (`�`) in place of that half, so two passwords that differed only there gave the same key. `encode(bytes)` wrote U+FFFD in the same way for bytes that aren't UTF-8. Both now throw an `IsoCryptoInputError`.

You are affected if you:

- cut text by its length before you pass it in. `hash(title.slice(0, 100))` throws for a title with an emoji in just that place, and works for every other, so your tests may not have a case of it. Cut by code point (`[...title].slice(0, 100).join('')`) to keep the emoji whole, or call `toWellFormed()` on the text for the same bytes as before.
- have a password, or any other stored text, that was cut like that.
- call `encode` without an encoding on a hash, a key or encrypted data. The text it gave couldn't be turned back into the bytes, so use `'hex'` or `'base64'`.
- call `encode` on what CBC or CTR decrypted with the wrong key, as when printing it.

The new encoding `'unsafe-lossy-utf8'` does what `'utf8'` did, for every input and for the output of `encode`, so what was encrypted with such a password still decrypts. The new types `InputEncoding` and `OutputEncoding` are the encodings an input can have, and those `encode` writes. `iso-crypto/unsafe-legacy-errors` throws a `TypeError` for what is now refused.
