---
"@leyman/eslint-config": minor
---

Update dependencies: @typescript-eslint/eslint-plugin@8.75.0, @typescript-eslint/parser@8.75.0, @typescript-eslint/utils@8.75.0, eslint-config-prettier@10.2.0, eslint-plugin-import-x@4.19.0, eslint-plugin-jsdoc@65.7.5, eslint-plugin-n@18.6.0, eslint-plugin-perfectionist@5.14.0, eslint-plugin-regexp@3.3.3, globals@17.15.0

New rules, on as errors: `import-x/no-self-package-import` outside `test/` (tests import the package by its own name, to test what its consumers get). `n/require-child-process-timeout` is off: a fixed timeout makes the result depend on how fast the machine is. `jsdoc/informative-docs` no longer checks `@default`, whose value may repeat the name it's the default of.
