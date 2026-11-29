---
"weighted-rendezvous-hash": patch
---

Reject node names that aren't well-formed Unicode with a `RangeError` naming the node. A lone surrogate is hashed as U+FFFD, so a name holding one hashed the same as another name: of two such nodes, the first got every key either would, and `share()` no longer matched the keys each received.
