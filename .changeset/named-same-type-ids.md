---
"haywire": patch
---

Document that only `.named()` tells apart ids of the same type: the string passed to `identifier<T>('name')` only labels the id in error messages, so binding `identifier<string>('a')` and `identifier<string>('b')` in one module fails as "already bound".
