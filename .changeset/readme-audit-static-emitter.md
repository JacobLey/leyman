---
"static-emitter": patch
---

README: the types need TypeScript's `dom` lib, since `@types/node` doesn't declare `EventInit`, `CustomEventInit` or `AddEventListenerOptions` globally.
