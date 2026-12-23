---
description: launchAwsEmulator, its options, the AwsEmulator it returns, and its errors.
---

# API

## `launchAwsEmulator(options?)`

Starts AWS Emulator on a free port (`-p 0`) of 127.0.0.1 (`-b 127.0.0.1`, the address its certificate covers), with authentication on (`-a on`) and telemetry off (`-t off`), and waits for the line it logs once it serves requests. Lines before it, JSON or not, are ignored. It then reads the files that line names: the certificate authority, the config (for the region) and the run's keys beside it.

| Option           | Type     | Default          | Description                                                                                                                                                                                      |
| ---------------- | -------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `binary`         | `string` | `'aws-emulator'` | The emulator's executable, a path or a name looked up on `PATH`.                                                                                                                                 |
| `idleTimeoutMs`  | `number` | `600000`         | Milliseconds without an API call after which the emulator exits on its own (`--idle-timeout`). A positive multiple of 1000, since the emulator takes whole seconds, or `AwsEmulatorOptionError`. |
| `startTimeoutMs` | `number` | `10000`          | How long to wait for the startup line before killing the emulator. Above 0 and at most 2147483647 (`setTimeout`'s limit), or `AwsEmulatorOptionError`.                                           |
| `stopTimeoutMs`  | `number` | `10000`          | How long `stop()` waits for the emulator to exit after `SIGTERM` before killing it (`SIGKILL`). Above 0 and at most 2147483647, or `AwsEmulatorOptionError`.                                     |

**Returns** `Promise<AwsEmulator>`. When it rejects after the emulator started running, it has stopped the emulator first.

Telemetry is always off for the runs it starts, since `-t on` can't override `EMULATOR_TELEMETRY` or the emulator's config file anyway. To run the emulator with telemetry, start it from its own command line (`aws-emulator`) instead.

An emulator that gets no API call for `idleTimeoutMs` exits on its own, without a word to the test process: the next request fails as a refused connection (`ECONNREFUSED`). The default of 10 minutes is far longer than a suite's pauses between requests, short of stopping at a debugger breakpoint. Raise it for a suite that waits longer between requests.

An emulator never outlives the process that started it, and never keeps that process running either. A process that forgets `stop()` still exits once it has nothing left to do, and its emulator is killed with it, as it is after `process.exit()`, an uncaught exception, or a test runner that skipped the hook that stops it.

Node.js can do nothing once it is killed by a signal (`SIGKILL`, a `SIGTERM` it doesn't handle, or the kernel running out of memory). So each emulator has a small `/bin/sh` beside it, named `aws-emulator-lifeline`, which waits for the process to go away. It then stops the emulator as `stop()` would, and ends when the emulator does. Where there is no `/bin/sh`, as on Windows, the emulator of a killed process runs until its idle timeout.

## `AwsEmulator`

| Property                  | Type                               | Description                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`                | `string`                           | Where it serves every AWS API, such as `https://127.0.0.1:43085`.                                                                                                                                                                                                                                                                                                                       |
| `region`                  | `string`                           | The region of its config file (`us-east-1`).                                                                                                                                                                                                                                                                                                                                            |
| `credentials`             | `{ accessKeyId, secretAccessKey }` | The run's keys. An AWS SDK client takes this object as its `credentials`.                                                                                                                                                                                                                                                                                                               |
| `ca`                      | `string`                           | Its certificate authority as PEM. `awsClientConfig()` passes it to an SDK client.                                                                                                                                                                                                                                                                                                       |
| `caFile`                  | `string`                           | The path of the same certificate authority, for a client that only takes a file. Deleted when the emulator stops.                                                                                                                                                                                                                                                                       |
| `stop()`                  | `() => Promise<void>`              | Sends `SIGTERM`, which makes the emulator delete its files and exit, and resolves once it has exited. An emulator still running after `stopTimeoutMs` is killed, leaving its files behind, and a process the emulator started that still holds its output keeps `stop()` waiting a second at most. Calling it again, or after the emulator exited on its own, only waits for that exit. |
| `[Symbol.asyncDispose]()` | `() => Promise<void>`              | The same as `stop()`, for `await using`.                                                                                                                                                                                                                                                                                                                                                |

## `awsClientConfig(emulator)`

The configuration of an AWS SDK for JavaScript v3 client of the emulator. Without it, the SDK still reads every setting a client isn't given from the environment and `~/.aws/config`, so a developer's `AWS_USE_FIPS_ENDPOINT` (which the SDK refuses together with a custom endpoint) or `AWS_MAX_ATTEMPTS` would change the tests. It fixes all of them:

| Property               | Value                                                                                                                                                            |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`, `region`   | The emulator's.                                                                                                                                                  |
| `credentials`          | The run's keys.                                                                                                                                                  |
| `requestHandler`       | `{ httpsAgent: { ca } }`: the SDK's Node.js handler builds an `https.Agent` trusting only the emulator's certificate authority, and destroys it with the client. |
| `useFipsEndpoint`      | `false`                                                                                                                                                          |
| `useDualstackEndpoint` | `false`                                                                                                                                                          |
| `maxAttempts`          | `3`, the SDK's default.                                                                                                                                          |
| `retryMode`            | `'standard'`, the SDK's default.                                                                                                                                 |

It takes an `AwsEmulator`, or the same `endpoint`, `region`, `credentials` and `ca` passed to another process, such as a server the tests start (typed `AwsEmulatorConnection`). It returns a new plain object each time, typed `AwsClientConfig`, so the package needs no SDK.

```ts
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { awsClientConfig, launchAwsEmulator } from 'aws-emulator-launch';

await using emulator = await launchAwsEmulator();
const dynamodb = new DynamoDB(awsClientConfig(emulator));
```

## Errors

Every error extends `AwsEmulatorError`.

| Error                          | When                                                                                                                                                                                                                                                                         | Properties                                             |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `AwsEmulatorNotRunError`       | The binary couldn't be run, most often because it isn't installed or isn't on `PATH`. The message links AWS's install guide.                                                                                                                                                 | `binary`, and the spawn error as `cause`               |
| `AwsEmulatorExitError`         | The emulator exited before it started, for instance on an option it doesn't know.                                                                                                                                                                                            | `code`, `signal`, `output`                             |
| `AwsEmulatorStartTimeoutError` | No startup line within `startTimeoutMs`, so the emulator was killed (`SIGKILL`). Either it needs longer, or it is a release before 1.0.290, which always ends here: the message blames the one the installed version (`--version`) leaves, or names both when it can't tell. | `timeoutMs`, `output`, `version` (`null` when unknown) |
| `AwsEmulatorFileError`         | A file the startup line names couldn't be read, or lacks the region or a key.                                                                                                                                                                                                | `file`                                                 |
| `AwsEmulatorOptionError`       | An option it can't pass to the emulator: an `idleTimeoutMs` that isn't a positive whole number of seconds, or a `startTimeoutMs` or `stopTimeoutMs` that isn't above 0 and at most 2147483647. The emulator isn't started.                                                   |                                                        |

`output` is what the emulator wrote to its standard output and error before it failed.

```ts
import { AwsEmulatorNotRunError, launchAwsEmulator } from 'aws-emulator-launch';

try {
    await launchAwsEmulator();
} catch (error) {
    if (error instanceof AwsEmulatorNotRunError) {
        throw new Error('aws-emulator is missing: rebuild the devcontainer', { cause: error });
    }
    throw error;
}
```
