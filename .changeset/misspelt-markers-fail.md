---
"barrelify": patch
---

An index file whose first line only starts with the marker, like `// AUTO-BARREL Subdirectories` or `// AUTO-BARREL: all`, fails, naming the file, before any barrel is written. It used to be rewritten as a plain `// AUTO-BARREL`, which dropped the subdirectories. If you have text after the marker, move it or remove it, as the first run would have done. Spaces after the marker, and a byte order mark before it, are accepted.

- Declaration files for other file types (`app.d.css.ts`) aren't exported, and a quote in a file name is escaped. Both gave barrels that failed to load.
- `.gitignore` rules match case exactly, as in Git on Linux. `Build/` also ignored `build/`.
- Links to directories aren't searched for index files. A barrel outside `cwd` was rewritten through one.
