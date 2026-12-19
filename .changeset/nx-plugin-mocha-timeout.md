---
"@leyman/nx-plugin": patch
---

`mocha-unit-test` and `mocha-integration-test` take their timeout from `MOCHA_TIMEOUT` (milliseconds) when it is set, and keep 2 and 10 seconds otherwise. Set it in CI to a value that only catches a hang, so a slow shared runner doesn't fail tests that are fine. The variable is an input of both targets. Run the `targets` executor to update `nx.json`.
