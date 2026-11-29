---
"format-file": minor
---

Naming a formatter that isn't installed (`formatter: 'biome'` or `'prettier'`) now rejects with the new `FormatterNotInstalledError`, which names the package to install, instead of silently leaving the content unformatted. Only the default, `formatter: 'inherit'`, still leaves content unchanged when no formatter is installed. `unsafeFallback: true` keeps leaving it unchanged.
