---
"format-file": patch
---

Lower the optional peer ranges to the oldest versions format-file is tested with, rather than the versions current at each release: `@biomejs/biome` `^2.6.2` (from `^2.6.4`) and `prettier` `^3.5.0` (from `^3.9.10`). Prettier 3.5 is the first to load TypeScript config files, which format-file treats as Prettier configs.
