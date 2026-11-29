---
"format-file": patch
---

The published declarations no longer import Prettier's types, so a project with only Biome installed type-checks with `skipLibCheck: false` instead of failing with `Cannot find module 'prettier'`.
