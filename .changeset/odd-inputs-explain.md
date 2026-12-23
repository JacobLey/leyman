---
"genever": patch
---

Inputs that failed in a confusing way, or generated types that don't compile, now work or say what is wrong:

- A definition whose name has a character TypeScript doesn't allow in one, such as `area²`, is left with those it does.
- A JSON file that starts with a byte order mark is read.
- A Swagger 2.0 document fails as not supported, rather than as a schema with an unknown keyword, or without strict mode, as the type `unknown`.
- `openapi: 3.1` in YAML, a number, fails with what to write instead.
