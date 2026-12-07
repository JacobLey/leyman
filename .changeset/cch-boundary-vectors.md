---
"constant-consistent-hash": patch
---

The test vectors it ships for ports (`out/test-vectors.json`) also cover the smallest code point of each UTF-8 length and the first after the surrogates, and two ranges that are neither powers of 2 nor one past (3 × 2^31 and 2^47 + 2^46), where a key can land on its block's second bucket.
