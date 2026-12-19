---
"lamassu": minor
---

`scope`, and the `page`, `countVisible` and `countExact` calls built on it, start the loaders of every viewer fact the scope reads at once, in the policy's order, instead of one after another, so a scope reading four facts waits for one round trip rather than four. Those loaders now run together: give them a pool, or a client that queues its queries. When one fails, the others are still asked, and the call fails once all have finished, with the error of the first failing fact in the policy's order (SPEC 0.3, section 12).
