---
"normalized-react-query": patch
---

Resources can link to each other in a cycle, such as a book to its author and the author to their books. Once both were cached, reading either one never returned.

A query that many links lead to is now propagated once each time the data is read or loaded, not once per path to it. With six levels of ten queries that all link to the next level, that is 51 calls to `propagate` rather than 111,111.
