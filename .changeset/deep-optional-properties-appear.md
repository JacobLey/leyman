---
"juniper-arbitrary": patch
---

Optional properties nested more than four objects deep now appear. Only recursion was meant to stop a few levels deep, but every optional property stopped there, so a schema of seven nested `{ p?: ... }` objects never generated the innermost ones.
