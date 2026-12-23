# aws-emulator-launch

## 0.3.0

### Minor Changes

- 93dfc07: An emulator never outlives the process that started it, even one that is killed. Node.js runs nothing after a `SIGKILL`, an unhandled `SIGTERM` or running out of memory, so the emulator used to run until its idle timeout, 10 minutes by default. A small `/bin/sh` beside each emulator now waits for the process to go away, and stops the emulator then.
  
  An emulator doesn't keep its process running either. One that nobody stopped used to hold the process open until the idle timeout.

## 0.2.1

### Patch Changes

- bb7a284: Kill the emulators a process started and never stopped when it exits (by `process.exit()`, an uncaught exception, or a test runner that skipped the hook calling `stop()`), rather than leave each running until its idle timeout. A process killed by a signal runs no exit listener, so its emulators still end at their idle timeout.
- 5a62dde: The README says that the package's declarations need `@types/node`, and names the `AwsEmulatorConnection` and `AwsClientConfig` types `awsClientConfig()` takes and returns. `AwsEmulatorFileError`'s documentation no longer says a missing certificate raises it, since only an unreadable file, or a config or credentials file without the region or a key, does.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.

## 0.2.0

### Minor Changes

- 4de8746: - `startTimeoutMs` and `stopTimeoutMs` must be above 0 and at most 2147483647, like `idleTimeoutMs`. Any other value throws `AwsEmulatorOptionError`.
  - On a start timeout, `AwsEmulatorStartTimeoutError` checks the installed version: from 1.0.290 it says to raise `startTimeoutMs`, an older one is blamed as before, and an unreadable one gets both causes.
  - `AwsEmulatorStartTimeoutError` has a new `version` field (`null` when unknown), set by an optional third constructor argument.

## 0.1.0

### Minor Changes

- e3e2de8: First release: `launchAwsEmulator()` starts AWS Emulator on a free port for tests, with authentication on and telemetry off, and returns its endpoint, region, keys and certificate authority, with `awsClientConfig()` for an AWS SDK client of it and `stop()` (or `await using`) to end it, which escalates to `SIGKILL` after `stopTimeoutMs`. A malformed option (an idle timeout that isn't a positive whole number of seconds, say) is an `AwsEmulatorOptionError`. Needs AWS Emulator 1.0.290 or later.
