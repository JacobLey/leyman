---
'juniper-arbitrary': minor
---

Supports fast-check 5 as well as 4: the `fast-check` peer range is now `^4.11.0 || ^5.0.0`. The floor rises from 4.9.0 to 4.11.0, the first 4.x on `pure-rand` 8, which juniper-arbitrary now depends on to probe string lengths synchronously, as fast-check 5's `sample` is asynchronous. The values generated for a given seed are the same as before.
