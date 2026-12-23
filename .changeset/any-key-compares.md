---
"juniper-arbitrary": patch
---

Generating no longer throws `a.toString is not a function` now and then for a schema with `uniqueItems`, or a `const` or `enum` of objects. fast-check likes to name properties `valueOf` and `toString`, and Ajv, which checks each value, calls those when it compares two objects ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)). Objects are now compared by their own properties alone.
