---
"@leyman/eslint-config": patch
---

Turn `n/no-sync` off in JavaScript files. The rule asks for type information on every sync call inside a function, and JavaScript is linted without it, so ESLint failed on such a file with "You have used a rule which requires type information". TypeScript files keep the rule.
