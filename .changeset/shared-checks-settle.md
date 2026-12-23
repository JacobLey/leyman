---
"lease-cache": minor
---

Reads of one key that wait in the same process now share their checks for the value. With 500 readers waiting on one load, Valkey runs 521 scripts rather than 9,982.

Reads that ran out of `waitMs` share a load too, if it started after they did, so a load that takes longer than `waitMs` no longer runs once per reader. The 500 readers above make 2 loads rather than 500. Each read still gets a value of its own.
