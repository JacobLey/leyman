---
"lamassu": minor
---

Implements SPEC 0.3, so policy documents name `"lamassu": "0.3"` and 0.2 documents are refused. A `page` or `countVisible` walk remembers each key with every position it was handed at: a key again at a position it had is still a `LamassuLoaderError` (the fetcher didn't advance), but a key again at another position, a row whose order values changed between two fetches of an ordered page, is now skipped (not loaded, decided, counted or returned again, its position still the one the walk goes on from) instead of failing the call. A repeated key now fails the call before its batch is decided. Unordered walks are unchanged.
