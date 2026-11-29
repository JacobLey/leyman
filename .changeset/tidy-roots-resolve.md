---
"@leyman/nx-plugin": patch
---

`init` installs `typescript` at the root as TypeScript 6 (`npm:@typescript/typescript6`), next to `@typescript/native`. Without it, pnpm gave Nx TypeScript 7 as its `typescript` peer, and every Nx command failed with `tsModule.readConfigFile is not a function` once the first package was added.

`init` sets `pluginsConfig["@nx/js"].analyzeSourceFiles` to `false` in `nx.json`, so Nx reads dependencies from `package.json` alone. With import analysis on, a package whose tests import it by name depended on its injected copy, so editing its tests or README reran every target of the package and of its dependents.

The `package` generator points `types` at `./dist/index.d.ts`.
