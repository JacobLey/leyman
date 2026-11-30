---
"aws-emulator-launch": minor
---

Reject a `startTimeoutMs` or `stopTimeoutMs` that isn't above 0 and at most 2147483647 with `AwsEmulatorOptionError`, as `idleTimeoutMs` already was. `setTimeout` turns such a value into 1 ms, so `stopTimeoutMs: NaN` killed the emulator 1 ms after asking it to stop, and `-1` printed a Node warning.

`AwsEmulatorStartTimeoutError` no longer always blames the version. On a start timeout the binary is asked its `--version`: an installed version of 1.0.290 or later means the timeout was too short, and the message says to raise `startTimeoutMs` (naming it); an older one is blamed as before; when the version can't be read, the message gives both causes. The error has the new `version` field (`null` when unknown), set by an optional third constructor argument that defaults to `null`, so existing constructions still compile.
