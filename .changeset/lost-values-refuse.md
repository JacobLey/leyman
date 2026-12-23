---
"populate-files": major
---

Object content that JSON would lose part of rejects with a `TypeError`, which names the file and where the value is, such as `content.servers[1].port`. It used to be written without it: a `Map`, `Set`, `Blob` or promise as `{}`, and `NaN` or an `undefined` item of an array as `null`. Content that was `undefined` was written as the text `undefined`.

Functions, symbols, errors, typed arrays, and other instances of a class with no properties of their own are refused too. Instances with fields, anything with `toJSON` (such as a `Date`), objects without a prototype and properties that are `undefined` are written as before.

Convert the value to what the file should hold. To write what `JSON.stringify` makes of it regardless, pass its result as the content.
