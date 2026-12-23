---
"juniper": patch
---

`default` given to a constructor no longer narrows the schema's type to that one value. `stringSchema({ default: 'abc' })` is typed `string`, not `'abc'`, and `numberSchema({ default: 20 })` is `number`, matching what they accept. The JSON Schema is unchanged. A type that relied on the narrowing gets wider: use `enumSchema`, or a type argument such as `stringSchema<'a' | 'b'>(...)`, for a literal type.
