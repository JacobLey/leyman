# aws-emulator-launch-go

## 0.3.0

- The emulator is stopped when the process that started it ends without calling `Stop`, however it ends: a panic, `go test`'s `-timeout`, `SIGKILL`, or the kernel out of memory. It used to run until its idle timeout, 10 minutes by default. A small `/bin/sh` beside each emulator waits for that, and ends with it. Where there is no `/bin/sh`, the idle timeout still applies.

## 0.2.0

- A negative `StartTimeout` or `StopTimeout` matches `ErrOption`, before anything starts, as an `IdleTimeout` that isn't whole seconds already did. A timer fires at once on a negative duration, so a negative `StopTimeout` killed the emulator straight after asking it to stop.
- `ErrStartTimeout` no longer always blames the version. On a start timeout the binary is asked its `--version`: an installed version of 1.0.290 or later means the timeout was too short, and the message says to raise `StartTimeout` (naming it); an older one is blamed as before; when the version can't be read, the message gives both causes.

## 0.1.0

- First release: `Launch` starts AWS Emulator on a free port for tests, with authentication on and telemetry off, and returns its endpoint, region, keys and certificate authority, an `HTTPClient` that trusts it, and `Stop` to end it, which escalates to `SIGKILL` after `StopTimeout`. A malformed option (an idle timeout that isn't a positive whole number of seconds, say) matches `ErrOption`. Needs AWS Emulator 1.0.290 or later.
