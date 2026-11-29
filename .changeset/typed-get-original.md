---
"haywire-launcher": patch
---

Type `getOriginal()` as what the container builds for the launched id: the entry class's instance when launched with a class (or the id's type when launched with an id, `EntryScript` without one), rather than `Main`, so a test reaches the class's members without a cast. `WrapperMain` takes the instance type as an optional type parameter, defaulting to `Main`.
