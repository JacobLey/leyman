---
"entry-script": patch
---

A script that calls `process.exit()` from work a `beforeExit` listener started is no longer said to have ended before its `main()` did, with exit code 13. It was when that work finished before Node's event loop came around once, as a timer that was already due or a server starting to listen does.
