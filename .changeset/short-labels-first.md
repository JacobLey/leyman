---
"juniper-validator": patch
---

The `idn-hostname` and `idn-email` formats reject an A-label (`xn--…`) over 63 characters before decoding it. Decoding takes time by the square of the length, so one of 90 kB took about 3 seconds.
