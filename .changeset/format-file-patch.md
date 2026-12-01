---
"format-file": patch
---

- `formatText` returns the text unchanged when Biome's config turns formatting off for its language (e.g. `json.formatter.enabled: false`), instead of rejecting with `Biome failed to format`.
- A missing file is left unchanged with Biome 2.6.9 and later too, as with Prettier, instead of rejecting with `Biome failed to format` (`fs/cantRead`).
- Lower the optional peer ranges to the oldest versions tested: `@biomejs/biome` `^2.6.2` and `prettier` `^3.5.0`.
- The published declarations no longer import Prettier's types, so a project with only Biome installed type-checks with `skipLibCheck: false`.
