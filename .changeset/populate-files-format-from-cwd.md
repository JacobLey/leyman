---
"populate-files": patch
---

Object `content` and the manifest are formatted with the Biome or Prettier config found from the `cwd` option, as `targetDir` and `manifest` are resolved from it, rather than from the process's working directory.
