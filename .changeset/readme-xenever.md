---
"xenever": patch
---

The README's `loadXsd` example passes `elements[0]`, which is possibly `undefined` under `noUncheckedIndexedAccess`, to `parse`; it now passes `elements[0]!`.
