---
"@leyman/nx-plugin": minor
---

`mocha-unit-test` and `mocha-integration-test` run Mocha with `mocharc.js` of `@leyman/configs` 0.5.0 or later, so a suite fails when it has no tests, when one is narrowed by `.only`, when a promise rejects with nothing handling it, and when the process ends before Mocha does. A package's own `.mocharc` file is no longer read: `configs.mocha` names another config. Update `@leyman/configs`, then run the `targets` executor to update `nx.json`.
