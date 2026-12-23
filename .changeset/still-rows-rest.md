---
"normalized-react-query": patch
---

A link to the same query is now the same object each time the data is read. Links were new objects before, so every item that held one looked changed whenever any part of the data did, and memoized rows all rendered again. After a refetch that changes one of 100 linked rows, 1 row renders rather than 100.
