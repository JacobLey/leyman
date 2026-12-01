---
"weighted-rendezvous-hash": patch
---

- Reject a node name that isn't well-formed Unicode (a lone surrogate) with a `RangeError` naming the node, since it could hash the same as another name.
