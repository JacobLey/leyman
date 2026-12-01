---
"juniper-validator": minor
---

- Validate the `iri` and `iri-reference` formats by RFC 3987. A schema using them was rejected as having an unknown format.
- Validate the `idn-hostname` and `idn-email` formats by IDNA2008 and RFC 6531. Their tables are about 14 kB gzipped, so they're opt-in: `makeValidator(schema, { formats: idnFormats })`, with `idnFormats` from `juniper-validator/idn`.
