---
"format-file": minor
---

Add a `cwd` option to `formatFile`, `formatFiles` and `formatText`: the directory the formatter's config is found from, where Biome runs, and which relative paths resolve from. It defaults to `process.cwd()`, as before, so a tool formatting another project's files can now use that project's config. Which formatters are installed and configured is still determined once per process, now for each `cwd`. `formatText` also accepts `ext: '.jsonc'`.
