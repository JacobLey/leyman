---
"genever": patch
---

Without strict mode, definitions that refer to each other through `anyOf` no longer take exponentially long. Ten of them did not finish in minutes, and now take a second or so.
