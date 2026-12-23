---
"juniper": patch
---

Clearing a keyword of a referenced schema no longer writes an invalid or meaningless one beside the `$ref`, such as `title: null`, `format: null` or `maxLength: 1e308`.

- For a definition (`define`), clearing an annotation (`title(null)`, `description(null)`, `default()`) writes the schema inline without it.
- After `.ref(path)`, clearing a keyword JSON Schema has no empty value for makes `toJSON()` throw, since nothing beside a `$ref` can take back what the referenced schema has. Clear it before calling `ref`, or reference a schema without it. Values such as `minLength: 0` and `deprecated: false` are still written.
