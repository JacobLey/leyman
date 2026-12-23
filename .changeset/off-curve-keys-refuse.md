---
"iso-crypto": major
---

`compressEccPublicKey` and `decompressEccPublicKey` throw an `IsoCryptoInputError` for an uncompressed key that isn't a point on the curve. A compressed key keeps only one bit of y, so a key with a damaged y used to compress to a valid key of someone else's.

You are affected only if you compress or decompress uncompressed keys that aren't valid. `eccEncrypt`, `eccDecrypt` and `seal` never accepted them, so there is no option to allow one. The check takes 2 to 4 microseconds, by the curve.
