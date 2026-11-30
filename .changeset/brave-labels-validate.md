---
"juniper-validator": minor
---

Validate the `idn-hostname` and `idn-email` formats, which ajv-formats lacks, so a schema using `stringSchema().format('idn-hostname')` was rejected as having an unknown format. A hostname is mapped as UTS #46 maps it (fullwidth letters, uppercase, ideographic full stops), then each label is checked by IDNA2008 (RFC 5891, RFC 5892 and the RFC 5893 Bidi rule). An email address follows RFC 6531, with its domain an `idn-hostname` of at least two labels or an address literal. The Unicode 18.0 tables are built into the package, so every runtime gives the same answer.
