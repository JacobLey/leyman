# aws-emulator-launch

## 0.2.0

### Minor Changes

- 4de8746: - `startTimeoutMs` and `stopTimeoutMs` must be above 0 and at most 2147483647, like `idleTimeoutMs`. Any other value throws `AwsEmulatorOptionError`.
  - On a start timeout, `AwsEmulatorStartTimeoutError` checks the installed version: from 1.0.290 it says to raise `startTimeoutMs`, an older one is blamed as before, and an unreadable one gets both causes.
  - `AwsEmulatorStartTimeoutError` has a new `version` field (`null` when unknown), set by an optional third constructor argument.

## 0.1.0

### Minor Changes

- e3e2de8: First release: `launchAwsEmulator()` starts AWS Emulator on a free port for tests, with authentication on and telemetry off, and returns its endpoint, region, keys and certificate authority, with `awsClientConfig()` for an AWS SDK client of it and `stop()` (or `await using`) to end it, which escalates to `SIGKILL` after `stopTimeoutMs`. A malformed option (an idle timeout that isn't a positive whole number of seconds, say) is an `AwsEmulatorOptionError`. Needs AWS Emulator 1.0.290 or later.
