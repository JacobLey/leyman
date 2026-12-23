---
"@leyman/nx-plugin": patch
---

The test targets set `NODE_V8_COVERAGE` themselves instead of running under `c8`, which built a report after the tests that nothing read. Each suite is 150 milliseconds or so faster, and `coverage-report` checks the same coverage. Run the `targets` executor to update `nx.json`.
