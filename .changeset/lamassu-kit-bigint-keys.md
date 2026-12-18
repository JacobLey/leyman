---
"lamassu": patch
---

The test kit (`lamassu/testing`) names rows by their key as the gate reads it, so `checkCandidates`, `compareWithReference`, `accessReport` and the other checks work on rows with `bigint` key columns (which threw `Do not know how to serialize a BigInt`), and a `bigint` and the number it holds name one row. A key column holding a value of another type is a `LamassuUsageError` naming the resource and columns.
