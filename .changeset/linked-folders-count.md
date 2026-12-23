---
"find-import": patch
---

A search on Windows reaches the root of `cwd`'s own drive. It used to stop at the root of the drive the process runs on, so on any other drive it found nothing.

`cwd` is also found inside `startAt` when either is given through a symbolic link, which used to give `null`.
