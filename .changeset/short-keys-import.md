---
"iso-crypto": patch
---

In the browser, `eccEncrypt` and `eccDecrypt` take a private key without its leading zero bytes (or with extra ones), as they do on Node.js. Browsers rejected one with a `DataError`, as Web Crypto requires the key to be exactly the curve's length, so a key that `node:crypto` returned without its leading zeros failed only in the browser.
