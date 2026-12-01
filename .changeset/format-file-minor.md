---
"format-file": minor
---

- Naming a formatter that isn't installed (`formatter: 'biome'` or `'prettier'`) rejects with the new `FormatterNotInstalledError`, naming the package to install. The default `formatter: 'inherit'`, or `unsafeFallback: true`, still leaves content unchanged.
- Add a `cwd` option to `formatFile`, `formatFiles` and `formatText`: where the formatter's config is found from, Biome runs, and relative paths resolve from. It defaults to `process.cwd()`.
- `formatText` accepts `ext: '.jsonc'`.
