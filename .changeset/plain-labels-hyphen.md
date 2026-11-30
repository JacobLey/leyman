---
"juniper-arbitrary": patch
---

`idn-hostname` values, and the domains of `idn-email` ones, no longer have a label with hyphens as its 3rd and 4th characters, such as `e2rt4--c-3dg.z7--3smrc7.mbs`. IDNA2008 reserves those for A-labels (`xn--`), so juniper-validator rejects them, and about 1 in 1000 values had one. A plain `hostname` or `email` still may, as RFC 1123 allows it.
