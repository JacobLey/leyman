---
"lamassu": patch
---

Hardening from an audit:

- `authorizeMany` finds a key written twice in one pass, so tens of thousands of keys no longer take seconds.
- A gate reads each field of its principal once, into a frozen copy it plays and audits: a principal whose fields are getters, or that is changed after `createGate`, can no longer be checked as one kind and played as another.
- A `Date` is copied from the time the rules read, so a subclass whose `getTime()` disagrees with the time it holds is returned as decided.
- `unsafeBypass` copies the rows before it awaits the audit sink, so it returns the rows it audited.
- `unsafeRawWrite` and `unsafeUncheckedAggregate` throw `LamassuUsageError` for a callback that isn't a function before they spend the gate or audit, as `apply` does for its applier.
