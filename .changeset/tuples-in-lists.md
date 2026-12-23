---
"juniper": patch
---

`arraySchema(tupleSchema()...)` and `new ArraySchema(tupleSchema()...)` have the right type, e.g. `[number, string][]`. It was `never`, so an object with such a property couldn't be assigned, and `.nullable()` on it didn't compile. Passing the tuple as `arraySchema({ items })` was right already. The JSON Schema is unchanged.
