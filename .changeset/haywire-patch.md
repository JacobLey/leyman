---
"haywire": patch
---

- `HaywireSyncSupplierError` lists exactly the unsafe synchronous suppliers. Which containers fail `check()` is unchanged.
- The type error for `createContainer()`/`toContainer()` with unbound dependencies names them in a `missingDependencies` property, e.g. `[type: string, named: "dbUrl"] | [type: Logger, named: null]`.
- `toMermaid()` numbers a list's bindings in list order (`binding 1 of 2`), so they are no longer drawn as identical nodes.
- A failing async binding cached by its scope (`singletonScope`, `requestScope` and the like), or a dependency of one, no longer causes an unhandled rejection. The failure goes only to the requests waiting for it.
- Ids named with a string and with a symbol stay apart: `id.named('sym:a')` no longer returns the id of `id.named(Symbol.for('a'))`.
- A failure shared by several dependents is reported once: the request rejects with the error itself rather than a `HaywireMultiError` repeating it, and a `HaywireMultiError` lists each cause once.
