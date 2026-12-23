---
"iso-crypto": patch
---

In a browser page that isn't a secure context, which has no `crypto.subtle`, functions that need it reject with an `IsoCryptoInputError` that says so. They rejected with a `TypeError` about `undefined`, or claimed that the platform doesn't support AES-256-GCM.
