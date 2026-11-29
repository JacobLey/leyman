---
"@leyman/eslint-config": patch
---

Declare the TypeScript and ESLint versions the config works with. The `typescript` peer was `*`, so `npm i typescript` installed TypeScript 7, which typescript-eslint can't load; it is now `>=5.9.2 <6.1.0` (typescript-eslint supports up to 6.0, and some sonarjs rules crash on TypeScript before 5.9). The `eslint` peer is lowered to `^10.4.0`, the oldest ESLint every included plugin supports. The README's install command now installs `typescript@6`.
