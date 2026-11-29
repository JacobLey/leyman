---
"lease-cache": patch
---

A `LeaseCacheDurationError`'s message says what a duration must be: `Invalid pollMs: NaN. It must be a finite number above 0.` (or `of at least 0` for `waitMs` and `staleMs`), rather than only `Invalid pollMs: NaN`.
