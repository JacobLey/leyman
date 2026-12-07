---
"juniper-arbitrary": patch
---

A schema that recurses through `prefixItems`, such as `{ "prefixItems": [{ "$ref": "#" }] }`, generates values instead of throwing `UnsatisfiableSchemaError: Recursion never bottoms out`.
