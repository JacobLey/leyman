---
"juniper-validator": patch
---

The README's `.validate` example narrows with `'issues' in result`, which doesn't narrow a Standard Schema result (its success type declares `issues?: undefined`), so it now checks `if (result.issues)`.
