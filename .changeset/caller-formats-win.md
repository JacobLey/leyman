---
"juniper-validator": patch
---

A format passed in Ajv's `formats` option replaces a built-in one of the same name, as it does in Ajv. The formats of ajv-formats, `iri` and `iri-reference` were added after the caller's, so `formats: { date: /^\d{8}$/ }` was silently ignored and `date` still meant RFC 3339's full-date. This applies to `makeValidator` and `standaloneModule` alike.
