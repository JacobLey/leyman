---
"iso-crypto": patch
---

In the browser, `eccEncrypt` and `eccDecrypt` refuse an uncompressed public key that isn't a point on the curve, with a `DataError` as in Chromium and Firefox. WebKit's Web Crypto accepted one and ran ECDH with it, which can leak bits of the private key to whoever chose the key (an invalid curve attack). Node.js and the other browsers already refused it.
