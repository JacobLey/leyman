---
"weighted-rendezvous-hash": patch
---

Correct the README's claim about which keys move. A key only moves to a node whose size grew by a larger factor than its own node's, so an added or grown node only takes keys when it is the one change. In one `update()` that changes several nodes, a grown node can still give keys to a node that grew more or was added. The bound of less than twice the minimum holds for any update.
