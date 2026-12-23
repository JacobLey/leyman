---
"juniper": patch
---

Serializing for OpenAPI 3.0 throws when a definition has a name it doesn't allow for a component, such as `define('A b')`. The document was written anyway, and was invalid. Imported schemas were already checked. OpenAPI 3.0 allows letters, digits, `.`, `-` and `_`.
