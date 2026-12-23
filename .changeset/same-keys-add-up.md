---
"juniper": patch
---

Setting `dependentRequired`, `dependentSchemas` or `patternProperties` twice for the same key applies both, as the schema's type already said and as `extend` does. Only the last one was kept: `.dependentRequired('a', ['b']).dependentRequired('a', ['c'])` was typed to need `b` and `c`, but the schema only required `c`. Required properties are joined, and a second schema for a key goes in an `allOf`. Output changes, and accepts less, where a key was set twice.
