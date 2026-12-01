---
"@leyman/nx-plugin": patch
---

- An unknown option fails naming it and the options its parent takes, e.g. `options/coverage/function is not an option. options/coverage takes: branches, functions, lines, statements`.
- `init` installs `typescript` at the root as TypeScript 6 (`npm:@typescript/typescript6`). With TypeScript 7, every Nx command failed with `tsModule.readConfigFile is not a function`.
- `init` fails, naming the range, when the workspace's `typescript` would install anything but TypeScript 6 at the root. Set the root's `devDependencies.typescript` to TypeScript 6.
- `init` sets `pluginsConfig["@nx/js"].analyzeSourceFiles` to `false` in `nx.json`, so Nx reads dependencies from `package.json` alone.
- The `package` generator points `types` at `./dist/index.d.ts`.
