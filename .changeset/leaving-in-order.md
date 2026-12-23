---
"haywire": patch
---

`disposeAsync()` disposes each singleton before every singleton its binding depends on, also those reached by a supplier or a deferred dependency. Those are often created last, so a server that got its database from a supplier used to see the database closed first. In a cycle, the one created last goes first.

An instance that several bindings return, such as one bound under two ids, is disposed once rather than once for each. If one of them sets a disposer, or is an instance bound with `withInstance()` or `bindInstance()`, that decides, and the default disposal of the others is skipped.
