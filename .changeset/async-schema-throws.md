---
"juniper-validator": patch
---

`makeValidator` throws for an `$async` schema, as `standaloneModule` already did. Ajv validates one asynchronously, returning a Promise, so `is()` returned `true` for any value (the Promise is truthy) and a failed validation went unhandled. `standaloneModule`'s error for one now says so too, rather than naming the Ajv helper its code needs.
