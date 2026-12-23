---
"format-file": patch
---

Biome is run several times when the files don't fit on one command line, which failed with `spawn E2BIG` (from about 32,000 characters of paths on Windows). A file whose name starts with `-` is formatted rather than read as an option, and `.biome.json` and `.biome.jsonc` count as a config, so a project with one isn't formatted by Prettier.
