---
"static-emitter": patch
---

`dispatchEvent(new TypedCustomEvent('name'))` without a detail checks the event against `name`'s detail type: it type-checks when that detail accepts `null` (the detail it is dispatched with) and is an error otherwise. The detail was inferred as the union of every declared event's detail, so the call was rejected even for an event whose detail accepts `null`, and an error for a required detail named the wrong types.
