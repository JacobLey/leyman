---
"mocha-chain": patch
---

Lower the `mocha` peer range to `^12.0.0`, the oldest Mocha 12 it is tested with, rather than the version current at each release (`^12.0.3`). `@types/mocha` stays at `^10.0.10`, the first with the generic `HookFunction` its types use.
