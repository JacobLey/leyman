---
"barrelify": major
---

A marker that has no effect fails, naming the file and line: one that isn't the first line of its file, or is written another way, such as `//AUTO-BARREL`. The file used to be left as it was. Correct the marker, or remove it if the file isn't a barrel.

Finding no barrel at all fails too, with a `BarrelifyNoBarrelsError`. It used to pass, whatever the reason. For a script that runs barrelify in every package, with or without barrels, pass `--unsafe-allow-none` (`unsafeAllowNone: true`).
