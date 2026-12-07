---
"genever": patch
---

A relative `$id` at the root of a schema resolves once, against the URI the file was read from (or `baseUri`), as are the references beside it. It was resolved a second time, against its own result, so in `input.json`, `$id: "sub/input.json"` beside `$ref: "b.json"` loaded `sub/sub/b.json` instead of `sub/b.json`.
