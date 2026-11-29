---
"juniper-validator": patch
---

Accept two shapes of valid JSON Schema that Ajv's strict mode rejected: a property in `properties` that a `patternProperties` pattern also matches (it must match both schemas), and a `required` property that `properties` doesn't name. Ajv's `allowMatchingProperties` is now on and `strictRequired` off by default; pass `allowMatchingProperties: false` or `strictRequired: true` to restore the checks. The strict mode errors left on, which reject a part of a schema that can never apply (such as a `nullSchema()` branch under a non-nullable object), now say what to change.
