---
"aws-emulator-launch": patch
---

Kill the emulators a process started and never stopped when it exits (by `process.exit()`, an uncaught exception, or a test runner that skipped the hook calling `stop()`), rather than leave each running until its idle timeout. A process killed by a signal runs no exit listener, so its emulators still end at their idle timeout.
