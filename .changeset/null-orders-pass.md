---
"juniper": patch
---

In OpenAPI 3.0 output, a nullable object with `dependentSchemas` accepts `null`. When the dependent schema was a definition, `null` was rejected, because the check for the property's absence never applied to it. The check now has `type: 'object'` when the schema is nullable, so output changes for those schemas.
