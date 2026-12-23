---
"@leyman/nx-plugin": minor
---

`coverage-report` leaves out a source that only declares types. It has no line to run, but c8 counted it as uncovered until a test imported it. Tests written only for that can go.
