---
"generated-signature": patch
---

A merge conflict in a manual section makes a file malformed, with reason `'merge-conflict'`. `verify()` said such a file was valid, since manual sections aren't in the hash, and `sign()` signed it. A conflict anywhere else between two signed versions of a file has this reason too, rather than `'duplicate-signature'` or a status of `'invalid'`.
