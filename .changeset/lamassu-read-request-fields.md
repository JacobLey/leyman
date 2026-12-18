---
"lamassu": minor
---

Read calls refuse a request field they don't take, as writes already did: `filter`, `require`, `read`, `explain`, `fromCopies`, `fromKeys`, `scope`, `page`, `countVisible`, `countExact`, `unsafeBypass`, `unsafeUncheckedAggregate` and `unsafeRawWrite` throw `LamassuUsageError` naming the first other field (`A filter request takes optional, views, not "optonal"`), so a misspelt field from a caller without the types fails rather than being ignored. `countVisible` now refuses `optional`, which it decided but never returned, and the messages for `scope` with `optional` and `countVisible` with `order` take the same shape.
