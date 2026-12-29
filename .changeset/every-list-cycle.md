---
'haywire': patch
---

`HaywireCircularDependencyError` names every cycle that goes through a list. Before, it stopped at the first element of the list with one, so fixing that cycle could reveal another.
