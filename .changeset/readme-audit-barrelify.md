---
"barrelify": patch
---

The README typed `barrelify`'s options as `BarrelifyOptions`, which isn't exported, so it now says to type them with `Parameters<typeof barrelify>[0]`. It also states the Node.js version it requires (24 or later).
