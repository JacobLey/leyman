---
"aws-emulator-launch": minor
---

- `startTimeoutMs` and `stopTimeoutMs` must be above 0 and at most 2147483647, like `idleTimeoutMs`. Any other value throws `AwsEmulatorOptionError`.
- On a start timeout, `AwsEmulatorStartTimeoutError` checks the installed version: from 1.0.290 it says to raise `startTimeoutMs`, an older one is blamed as before, and an unreadable one gets both causes.
- `AwsEmulatorStartTimeoutError` has a new `version` field (`null` when unknown), set by an optional third constructor argument.
