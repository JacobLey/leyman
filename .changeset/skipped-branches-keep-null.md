---
"juniper": patch
---

The type of an object, array or tuple schema with an `if` that has only a `then`, or only an `else`, treats the branch left out as allowing anything the schema does, `null` included. `objectSchema().nullable().if(x, { then })` was typed as never `null`, though the schema accepts it, and a tuple's type kept only the branch that was given. The JSON Schema is unchanged.
