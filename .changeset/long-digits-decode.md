---
"iso-crypto": patch
---

Hex text of any length decodes. Text over about 5.6 million characters threw a `RangeError` for overflowing the stack. Encoding and decoding large hex is also about ten times faster, and uses about a tenth of the memory.
