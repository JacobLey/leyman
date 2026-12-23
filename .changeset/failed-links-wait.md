---
"normalized-react-query": patch
---

A linked query that fails is no longer requested again on every render of a component that reads its parent. With an inline `select`, 20 renders made 22 requests. Hooks now try a failed link once more, then leave it to whoever reads the link, or to the next `.query()` of the parent.
