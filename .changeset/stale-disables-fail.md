---
"@leyman/eslint-config": minor
---

A disable comment that no longer suppresses anything is an error. It was a warning, which ESLint exits 0 on, so a stale one went unnoticed. `eslint --fix` removes them.
