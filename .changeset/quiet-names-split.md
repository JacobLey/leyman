---
"haywire": patch
---

Keep ids named with a string apart from ids named with a symbol. `id.named('sym:a')` returned the id already created by `id.named(Symbol.for('a'))`, and a string such as `'1'` could return the id of a unique symbol, so two different names shared one id (and one binding).
