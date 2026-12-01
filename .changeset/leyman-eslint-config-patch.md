---
"@leyman/eslint-config": patch
---

- The `typescript` peer is now `>=5.9.2 <6.1.0`, not `*`, which let TypeScript 7 install although typescript-eslint can't load it. Install `typescript@6`.
- Lower the `eslint` peer range to `^10.4.0`, the oldest ESLint every included plugin supports.
