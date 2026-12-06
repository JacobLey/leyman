---
"juniper": patch
---

Calling a `customSchema` method typed `never` (such as `description()`) through a cast throws, instead of returning a schema that has lost the given JSON.
