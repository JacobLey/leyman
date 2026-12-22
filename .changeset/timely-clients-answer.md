---
"lease-cache": patch
---

The README's examples limit how long the client waits for Valkey. With most clients' defaults, a read hung while Valkey was down, with `onUnavailable` too: over a minute with ioredis, and forever when Valkey accepted connections but never answered.
