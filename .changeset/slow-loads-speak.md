---
"lease-cache": minor
---

`onLeaseExpired` is called when a load outlived its lease, with the key and how long it took. Such a load returns its value but caches nothing, so a key whose loads are always slower than `leaseMs` is never cached, and until now only the `source` of `read()` told. Raise `leaseMs` above the time it reports.
