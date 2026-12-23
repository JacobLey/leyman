---
"lamassu": minor
---

The test kit passes data layers that are right. `checkCandidates` walks the fetcher as `page` does, so it takes one that returns `{ keys }`, where it threw a `TypeError`, and fails one that returns a candidate twice; given an `order`, it also checks that the candidates come in it. `checkRelation` compares values as rules read them, so a `Date` and its milliseconds, a `bigint`, or a field the fact doesn't declare make no difference. `memorySources` takes keys in any encoding a loader may be asked with.
