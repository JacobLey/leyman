---
"xenever": patch
---

`parse` throws a `TypeError` that says what to do when given something other than a string, such as a `Buffer`. Error messages quote at most the first 100 characters of a value, followed by its length, where a value of 5 MB made a message of 5 MB.
