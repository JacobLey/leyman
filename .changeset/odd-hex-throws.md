---
"iso-crypto": major
---

Hex of odd length is refused with an `IsoCryptoInputError`. It was read with a `0` in front, so `abc` and `0abc` were the same bytes, and text that had lost a character gave other bytes instead of an error. Upper and lower case are both accepted as before.

You are affected if you read hex that was cut short, or that `number.toString(16)` wrote, which leaves out leading zeros. That may be only some of your data. `encode` always writes two characters per byte.

The new encoding `'unsafe-loose-hex'` reads such text as before. It is only for input, so `encode` and `encodeObject` refuse it.
