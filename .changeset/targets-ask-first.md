---
"@leyman/nx-plugin": minor
---

The `targets` executor only writes `nx.json` and each `project.json` when asked to. A target without `check` used to write on your machine. It now writes nothing there, and fails if a file is out of date, with a message that says how to update it. Run it with `--no-check`, or set `"check": false` in its options.

Checking used to be the default when `CI` was set and writing anywhere else, so the same target did different things on different machines. It now checks everywhere. For one target that writes on your machine and checks in CI, set the new `"unsafeCheckInCi": true`. It fails together with `check`.

A workspace that loads the plugin is unaffected.
