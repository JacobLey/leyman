---
"entry-script": minor
---

A script whose `main()` never settles no longer ends as if it succeeded. When Node.js runs out of work while `main()` is still waiting, a message says so and the process exits with code 13, as Node.js does for a top-level `await`. A script that means to end there can call `process.exit()` or set `process.exitCode`.

After an `ExpectedError` the process now exits with code 1 even with a timer running or a connection open, which used to keep it alive. It exits once everything written to stdout and stderr is out, also to a slow pipe.
