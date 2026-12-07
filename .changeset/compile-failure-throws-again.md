---
"xenever": patch
---

A schema value that failed to compile throws again when parsed again, where an element declaration inside it was kept half compiled and the next `parse` threw a `TypeError`.
