---
"juniper-validator": minor
---

Validate the `iri` and `iri-reference` formats against RFC 3987's grammar, as JSON Schema 2020-12 defines them. ajv-formats lacks them, so a schema using `stringSchema().format('iri')` was rejected as having an unknown format.
