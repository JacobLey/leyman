---
"iso-crypto": patch
---

`deriveKey` throws the same `RangeError` on Node.js and in the browser for an HKDF `size` beyond 255 blocks of its hash (65,280 bits with SHA256), the most HKDF derives, and for more than 2,147,483,647 PBKDF2 `iterations`, the most `node:crypto` runs. Browsers rejected the first with an `OperationError`, and Chromium and WebKit ran the second without end.
