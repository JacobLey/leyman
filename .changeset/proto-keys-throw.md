---
"juniper-validator": patch
---

`makeValidator` throws for a `__proto__` key that Ajv would handle differently from what the schema says. Ajv skips a `__proto__` key in `properties`, `patternProperties` and `dependencies`, so a schema for a property named `__proto__` was never checked. With `useDefaults`, a property's `default` holding a `__proto__` key inserted a value whose prototype was set instead of a property (ajv-validator/ajv#2679). Both apply to every schema Ajv compiles for the validator, including each one a `$ref` reaches. A `__proto__` key anywhere else, such as in a `const`, an `enum`, an annotation or `dependentRequired`, validates correctly and is still accepted.
