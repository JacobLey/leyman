---
"unknown-error": patch
---

`getErrorMessage` returns `'[unreadable message]'` for an error-shaped object whose `message` getter throws, as it does for an Error, rather than `'[object Object]'`.
