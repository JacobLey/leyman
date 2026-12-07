---
"weighted-rendezvous-hash": patch
---

`moved()` returns exactly `0` when no key can move (the same nodes, or every size scaled alike), where shares that don't sum to exactly 1 in floating point, such as seven nodes of equal size, left about `1e-16`.
