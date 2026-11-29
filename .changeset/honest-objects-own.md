---
"juniper-validator": patch
---

Check only an object's own properties: Ajv's `ownProperties` option is now on by default, so `{}` no longer fails `properties: { constructor: ... }` or triggers `dependentRequired` on `valueOf`. Pass `ownProperties: false` for the old behaviour.
