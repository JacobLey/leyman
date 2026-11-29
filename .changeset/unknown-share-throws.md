---
"weighted-rendezvous-hash": minor
---

`share(name)` throws a `RangeError` for a name that no node given has, where it returned `0`, the same as a node of size `0`. A node of size `0` still has a share of `0`.
