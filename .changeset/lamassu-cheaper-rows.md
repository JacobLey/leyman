---
"lamassu": patch
---

A gate costs less per row, in time and in the memory it keeps, deciding exactly what it did before. On the package's benchmark (`nx run lamassu:bench`, loaders answering from memory, so the figures are the gate's own cost), `filter` of 10,000 rows takes about 49 ms rather than 63, `countVisible` of 10,000 about 38 ms rather than 52, `authorizeMany` of 10,000 keys about 120 ms rather than 160, and a gate holds about 172 bytes per row after a `filter` of 100,000 rows rather than 494. Calls that return only rows or counts no longer write a verdict for every row, every empty set and boolean among the row facts a gate memoizes is one shared value, and a gate holds one entry for a row fact's key rather than its load and its value apart.
