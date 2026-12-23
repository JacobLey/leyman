---
"lamassu": minor
---

A code rule gets each value as its types say, whatever a row or loader held: a `Date` as its milliseconds and a `bigint` as its number. It used to get the row's own `Date`, so a rule that called `setHours` on it changed the row the gate returned, and later answers. What a code rule or loader is given (its row, facts, keys and context) is frozen.
