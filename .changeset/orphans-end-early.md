---
"aws-emulator-launch": minor
---

An emulator never outlives the process that started it, even one that is killed. Node.js runs nothing after a `SIGKILL`, an unhandled `SIGTERM` or running out of memory, so the emulator used to run until its idle timeout, 10 minutes by default. A small `/bin/sh` beside each emulator now waits for the process to go away, and stops the emulator then.

An emulator doesn't keep its process running either. One that nobody stopped used to hold the process open until the idle timeout.
