---
"lamassu": minor
---

A row fact's loader answers each key by name, in any order:

```ts
// Before: a value per key, in the order of the keys
legalHold: async keys => {
    const held = await heldAmong(keys.map(key => key.id));
    return keys.map(key => held.has(key.id));
};

// Now: a `{ key, value }` per key
legalHold: async keys => {
    const held = await heldAmong(keys.map(key => key.id));
    return keys.map(key => ({ key, value: held.has(key.id) }));
};
```

A query returns rows in an order of its own, so a loader that didn't put them back gave each row another row's facts, a legal hold or a share among them, and nothing could tell. `key` holds the fact's key columns, so a row the query returned can be the key as it is. A key left out, answered twice or not asked for fails the call with `LamassuLoaderError`. A resource's `load` still returns its rows in order, since a row holds its own key, which the gate checks.
