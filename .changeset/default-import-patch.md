---
"default-import": patch
---

- A module whose default export is `null` or `undefined` is unwrapped to that value, as the return type says, rather than returned as the whole module.
