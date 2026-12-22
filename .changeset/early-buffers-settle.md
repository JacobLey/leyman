---
"iso-crypto": patch
---

Every asynchronous function uses the bytes it was called with, on Node.js and in every browser, whatever happens to them afterwards. `encrypt`, `decrypt`, `eccEncrypt` and `eccDecrypt`, and in the browser `hmac`, `verifyHmac` and `deriveKey` too, read some of their inputs after they had already returned a promise. So wiping a raw key right after the call (`key.fill(0)`) could encrypt with a key of zeros, without an error, and reusing the data's buffer encrypted its new contents. They now read every input before returning, and copy the bytes they use later.

Data encrypted while its key was being wiped decrypts with a key of zeros, not with the original key.
