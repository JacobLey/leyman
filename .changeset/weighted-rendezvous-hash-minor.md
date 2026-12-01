---
"weighted-rendezvous-hash": minor
---

- `share(name)` throws a `RangeError` for a name no node has, where it returned `0`. A node of size `0` still has a share of `0`.
