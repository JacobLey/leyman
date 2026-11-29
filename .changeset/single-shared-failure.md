---
"haywire": patch
---

Report a failure shared by several dependents once. When two dependencies of a request failed with the same error (e.g. both depend on one failed singleton), the request rejected with a `HaywireMultiError` listing that error twice. It now rejects with the error itself, and a `HaywireMultiError` lists each cause once.
