---
"iso-crypto": patch
---

`compressEccPublicKey` and `decompressEccPublicKey` throw an `IsoCryptoInputError` for a public key that isn't a compressed or uncompressed key for the curve (an even or odd prefix and the curve's coordinate length, or the prefix `04` and twice that), with the same message `eccEncrypt` and `eccDecrypt` give for one, on Node.js and in every browser. They only checked a compressed key's prefix: `compressEccPublicKey` compressed any longer input, such as 70 zero bytes or an uncompressed key with any prefix, and returned any shorter input as it was, and `decompressEccPublicKey` returned any longer input as it was. `eccEncrypt` and `eccDecrypt` check the form before Node.js or Web Crypto sees the key, so they throw the same error with no `cause` on both builds, where Node.js and the browser build gave the platform's error as the cause for some such keys. `iso-crypto/unsafe-legacy-errors` throws an `Error`, as iso-crypto 3 did for the keys it refused itself.
