---
"juniper-validator": patch
---

`uniqueItems`, and `const` and `enum` with an object value, no longer throw a `TypeError` for a value with a property named `valueOf` or `toString`, such as the body `[{"valueOf":1},{"valueOf":1}]`. Any client could send one. Two equal objects with an object under `constructor` are now taken as equal too, so `uniqueItems` rejects them. This is a bug of Ajv's ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)), so objects are now compared by a function of this package's own. Modules from `standaloneModule` get it from `juniper-validator/standalone`, without being generated again.
