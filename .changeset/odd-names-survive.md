---
"juniper": patch
---

An object property named `__proto__` is written to the schema. It was left out of `properties` (and `patternProperties` and `dependentSchemas`) while `required` still named it. Ajv skips a property of that name, so check it separately if you accept one.
