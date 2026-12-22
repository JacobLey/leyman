---
"xenever": patch
---

Generated files hold only what the generator writes, whatever names the XSD uses. A target namespace containing `*/` ended the comment it was printed in, and the rest of it ran as code. A type named `number` shadowed the global `Number`, which infinite facets are read from. A prefix named `__proto__` lost its namespace.

`parse` also keeps an attribute or element declared with the name `__proto__`, which replaced the prototype of `attributes` or `children` instead of being a property of it.
