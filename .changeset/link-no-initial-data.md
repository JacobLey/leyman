---
"normalized-react-query": minor
---

`link()` no longer accepts `initialData` or `initialDataUpdatedAt`. `propagate` runs whenever the parent's data is read, so `initialData` seeded the linked query on the first read only, timestamped at that read rather than when the parent's data was fetched, and a later fetch of the parent never updated it. To fill a linked query from the parent's data, call `populate()` in the parent's `queryFn` and link the params it returns: every fetch of the parent then writes it. The linked queries guide has a section on this.
