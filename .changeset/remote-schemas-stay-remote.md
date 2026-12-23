---
"genever": patch
---

Security fix: a schema loaded from a URL can no longer read files on your machine. A `file:` `$ref` in one was followed, so whoever served the schema could choose files to have written into the generated types, which are then committed or published. Any JSON or YAML file that reads as a schema was in reach. A `file:` `$ref` or `$id` in a schema from a URL now fails with a `GeneverLoadError`.
