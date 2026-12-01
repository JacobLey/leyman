---
"juniper-validator": minor
---

Validate the `idn-hostname` and `idn-email` formats, which ajv-formats lacks, by IDNA2008 and RFC 6531 with Unicode 18.0 tables. Their tables are about 14 kB gzipped, so they're opt-in: pass `idnFormats` from `juniper-validator/idn` as `makeValidator(schema, { formats: idnFormats })`. Without it, the unknown format error names that entry point. `iri` and `iri-reference` are built in, with no opt-in.
