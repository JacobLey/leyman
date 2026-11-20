---
"@leyman/eslint-config": patch
---

Comments that are leyman fork manifest region markers (`// fork-manifest:when ci`, `// fork-manifest:end`) no longer fail `capitalized-comments` or `unicorn/comment-content`, so a file can hold them without disabling either rule around them.
