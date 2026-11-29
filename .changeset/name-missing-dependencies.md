---
"haywire": patch
---

The type error for `createContainer()`/`toContainer()` on a module or container factory with unbound dependencies now names them, in a `missingDependencies` property next to the message, each as the type its provider receives and its `.named()` name, e.g. `[type: string, named: "dbUrl"] | [type: Logger, named: null]`.
