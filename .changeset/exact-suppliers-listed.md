---
"haywire": patch
---

`HaywireSyncSupplierError` now lists exactly the unsafe synchronous suppliers. It named a propagating supplier that was safe whenever another binding's supplier of the same output was unsafe (e.g. one in an isolated request), and left out an unsafe propagating supplier once a non-propagating supplier of the same output had been found unsafe. Which containers fail `check()` is unchanged.
