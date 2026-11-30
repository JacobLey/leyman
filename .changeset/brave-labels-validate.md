---
"juniper-validator": minor
---

Validate the `idn-hostname` and `idn-email` formats, which ajv-formats lacks, so a schema using `stringSchema().format('idn-hostname')` was rejected as having an unknown format. A hostname is mapped as UTS #46 maps it (fullwidth letters, uppercase, ideographic full stops), then each label is checked by IDNA2008 (RFC 5891, RFC 5892 and the RFC 5893 Bidi rule). An email address follows RFC 6531, with its domain an `idn-hostname` of at least two labels or an address literal. The IDNA tables (Unicode 18.0) are built into the package, so which characters a label may hold doesn't depend on the runtime. Only NFC normalization uses the runtime's own Unicode data (Unicode 16 on Node 22), so a hostname with characters newer than that may normalize, and so validate, differently from one runtime to the next.
