---
"haywire": minor
---

Clearer errors for mistakes types didn't catch:

- A dependency that is only bound as something laxer says so: `DB_URL (only bound as DB_URL(nullable), needed by Database)`, rather than calling it missing. `HaywireProviderMissingError` has the ids as `laxerIds`.
- An id created by another installed copy of haywire is refused with a `TypeError`. It used to be taken for a class with no name.
- An `undefined` dependency, usually a class imported from a module that imports this one, is refused with its position. It used to become a new id that nothing provides.
- A class without a name is called `(anonymous class)`, not an empty string.
