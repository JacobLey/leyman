---
'haywire': patch
---

A list with an eager element that reaches the same list again, through a deferred dependency, creates the eager request values its other elements need first. Before, `check()` accepted such a container, and requesting the list or preloading it threw `HaywireNotCreatedYetError`.
