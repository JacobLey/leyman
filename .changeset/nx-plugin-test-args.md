---
"@leyman/nx-plugin": patch
---

- The test targets pass their `args` option, and arguments after `--` on the command line, to the test runner. Since 0.6.0 they reached `leyman-portable-coverage store` instead, which failed, so a test target with `args` (such as `--exit` for Mocha) always failed.
