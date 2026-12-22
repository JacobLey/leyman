---
"lease-cache": patch
---

A read no longer waits on its own lease after its connection drops. A client such as ioredis sends a command again when the connection was lost before the reply, and the second run found the lease the first one took. The read then waited until `waitMs` or `leaseMs` on a load nobody had started, and so did every other read of the key.
