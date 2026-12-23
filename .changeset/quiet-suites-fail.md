---
"@leyman/configs": minor
---

`mocharc.js`, a Mocha config that fails the runs Mocha passes without testing anything: one with no tests, one narrowed by `.only` (pass `--grep` instead), one where a promise rejects with nothing handling it, and one whose process ends before Mocha does. Pass it with `mocha --config node_modules/@leyman/configs/mocharc.js`.
