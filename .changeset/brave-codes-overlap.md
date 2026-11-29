---
"juniper-arbitrary": patch
---

Generate strings for patterns that overlap, such as `startsWith('C-')` beside `pattern('^C-[A-Z]{3}[0-9]{2}$')`, and for `startsWith()` or `endsWith()` beside a `format`, which threw `UnsatisfiableSchemaError` although valid values exist. Each pattern and the format is now also generated from alone, with the text `startsWith()` or `endsWith()` fixes written over the ends, and whichever most often satisfies the schema is drawn the most.
