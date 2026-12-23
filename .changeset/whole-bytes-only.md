---
"iso-crypto": major
---

`randomBytes` refuses a `size` that isn't a whole number with an `IsoCryptoInputError`. It used to round it down, so `randomBytes(4.5)` gave 4 bytes, and a mistake in a calculation went unnoticed.

You are affected if you compute the size, as in `randomBytes(length / 2)`. To round down as before, pass `Math.floor(length / 2)`.
