---
"pg-dolly": patch
---

`close()` and `drop()` give connections up to 5 seconds to close before ending them. `pool.end()` in `pg` resolves before its connections have closed, so a clone dropped right after could end one of them, and the pool's `error` event failed the test.
