---
"static-emitter": patch
---

The types compile with only `@types/node`, without the `dom` lib or `skipLibCheck`. They named `EventInit`, `CustomEventInit` and `AddEventListenerOptions`, which only the `dom` lib declares globally, and now reach the same types through `Event`, `CustomEvent` and `EventTarget`.
