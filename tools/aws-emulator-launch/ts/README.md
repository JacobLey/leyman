<div style="text-align:center">

# aws-emulator-launch

Starts AWS Emulator for tests, on a free port, and returns its endpoint, credentials and certificate authority.

[![npm package](https://badge.fury.io/js/aws-emulator-launch.svg)](https://www.npmjs.com/package/aws-emulator-launch)
[![License](https://img.shields.io/npm/l/aws-emulator-launch.svg)](https://github.com/JacobLey/leyman/blob/main/tools/aws-emulator-launch/ts/LICENSE)

</div>

[AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html) runs AWS services (DynamoDB, SQS, EventBridge and more) on your own machine. It serves them over HTTPS, with a certificate authority it makes for each run, and checks that requests are signed with keys it also makes for each run. So before a test can send its first request, it needs to know where the emulator listens, which certificate authority to trust, and which keys to sign with.

Ideally each test process starts an emulator of its own, on a port nothing else uses, and stops it at the end. The emulator keeps everything in memory and starts in about 150 ms, so that costs little, and parallel runs never see each other's tables or queues.

`aws-emulator-launch` starts the emulator that way and waits until it serves requests. It returns the endpoint, the region, the run's keys and the certificate authority, and `awsClientConfig()` turns them into an AWS SDK client's configuration that reads nothing from your environment or `~/.aws/config`. Authentication stays on, as it is on AWS, and the emulator ends with the process that started it, even one that is killed, so a crashed test run leaves none behind. It works with any test runner, since it is a plain async function with no dependencies.

It doesn't install the emulator: install it as AWS describes. It needs version 1.0.290 or later, since earlier releases log a different line once they start. For a local environment you keep running, start the emulator from its own command line instead.

A [Go module](https://github.com/JacobLey/leyman/tree/main/tools/aws-emulator-launch/go) does the same for Go tests.

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/aws-emulator-launch/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
- [Also See](#also-see)

## Install

```sh
npm i -D aws-emulator-launch
```

## Example

```ts
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { awsClientConfig, launchAwsEmulator } from 'aws-emulator-launch';

await using emulator = await launchAwsEmulator();

const dynamodb = new DynamoDB(awsClientConfig(emulator));
await dynamodb.listTables({});
```

## Usage

The package is ESM only, and runs on Node.js 22.12 or later. Its declarations need Node.js's types (`@types/node`), which also declare `Symbol.asyncDispose` for `await using`. It runs `aws-emulator` from `PATH` unless you pass its path as `binary`.

In tests, start the emulator in a hook that runs once for a suite (Mocha's `before`, Vitest's `beforeAll`) and stop it in the matching hook. With Mocha, declare both hooks inside the suite, or in a function it calls. At the top level of a shared module they belong to the first test file that imports it, so under `--parallel` the emulator stops after that file, and the others in the same process find it gone. An emulator starts in well under a second, but takes about 3 seconds to make a DynamoDB table active, so let suites that need a table share one from an outer suite. The emulator starts empty, so tests create the tables and queues they use, ideally under names of their own so they don't need to clean up after each other.

The emulator's usage telemetry is off for the runs it starts (`-t off`), with no option to change it, since `-t on` can't override `EMULATOR_TELEMETRY` or the emulator's config file anyway. To run the emulator with telemetry, start it from its own command line (`aws-emulator`) instead.

An emulator that gets no API call for `idleTimeoutMs` exits on its own, without a word to the test process: the next request fails as a refused connection (`ECONNREFUSED`). The default of 10 minutes is far longer than a suite's pauses between requests, short of stopping at a debugger breakpoint. Raise it for a suite that waits longer between requests.

An emulator never outlives the process that started it, and never keeps that process running either. A process that forgets `stop()` still exits once it has nothing left to do, and its emulator is killed with it, as it is after `process.exit()`, an uncaught exception, or a test runner that skipped the hook that stops it.

Node.js can do nothing once it is killed by a signal (`SIGKILL`, a `SIGTERM` it doesn't handle, or the kernel running out of memory). So each emulator has a small `/bin/sh` beside it, named `aws-emulator-lifeline`, which waits for the process to go away. It then stops the emulator as `stop()` would, and ends when the emulator does. Where there is no `/bin/sh`, as on Windows, the emulator of a killed process runs until its idle timeout.

## API

### `launchAwsEmulator(options?)`

Starts AWS Emulator on a free port (`-p 0`) of 127.0.0.1 (`-b 127.0.0.1`, the address its certificate covers), with authentication on (`-a on`) and telemetry off (`-t off`), and waits for the line it logs once it serves requests. Lines before it, JSON or not, are ignored.

| Option           | Type     | Default          | Description                                                                                                                                                                                      |
| ---------------- | -------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `binary`         | `string` | `'aws-emulator'` | The emulator's executable, a path or a name looked up on `PATH`.                                                                                                                                 |
| `idleTimeoutMs`  | `number` | `600000`         | Milliseconds without an API call after which the emulator exits on its own (`--idle-timeout`). A positive multiple of 1000, since the emulator takes whole seconds, or `AwsEmulatorOptionError`. |
| `startTimeoutMs` | `number` | `10000`          | How long to wait for the startup line before killing the emulator. Above 0 and at most 2147483647 (`setTimeout`'s limit), or `AwsEmulatorOptionError`.                                           |
| `stopTimeoutMs`  | `number` | `10000`          | How long `stop()` waits for the emulator to exit after `SIGTERM` before killing it (`SIGKILL`). Above 0 and at most 2147483647, or `AwsEmulatorOptionError`.                                     |

**Returns** `Promise<AwsEmulator>`.

**Rejects** with one of the errors below. Whenever it rejects after the emulator started running, it has stopped the emulator first.

### `awsClientConfig(emulator)`

The configuration of an AWS SDK for JavaScript v3 client of the emulator, such as `new DynamoDB(awsClientConfig(emulator))`. Without it, the SDK still reads every setting a client isn't given from the environment and `~/.aws/config`, so a developer's `AWS_USE_FIPS_ENDPOINT` (which the SDK refuses together with a custom endpoint) or `AWS_MAX_ATTEMPTS` would change the tests. It fixes all of them:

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

### `AwsEmulator`

| Property                  | Type                               | Description                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------- | ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `endpoint`                | `string`                           | Where it serves every AWS API, such as `https://127.0.0.1:43085`.                                                                                                                                                                                                                                                                                                                       |
| `region`                  | `string`                           | The region of its config file (`us-east-1`).                                                                                                                                                                                                                                                                                                                                            |
| `credentials`             | `{ accessKeyId, secretAccessKey }` | The run's keys. An AWS SDK client takes this object as its `credentials`.                                                                                                                                                                                                                                                                                                               |
| `ca`                      | `string`                           | Its certificate authority as PEM. `awsClientConfig()` passes it to an SDK client; pass it yourself to any other client.                                                                                                                                                                                                                                                                 |
| `caFile`                  | `string`                           | The path of the same certificate authority, for a client that only takes a file. The emulator deletes it when it stops.                                                                                                                                                                                                                                                                 |
| `stop()`                  | `() => Promise<void>`              | Sends `SIGTERM`, which makes the emulator delete its files and exit, and resolves once it has exited. An emulator still running after `stopTimeoutMs` is killed, leaving its files behind, and a process the emulator started that still holds its output keeps `stop()` waiting a second at most. Calling it again, or after the emulator exited on its own, only waits for that exit. |
| `[Symbol.asyncDispose]()` | `() => Promise<void>`              | The same as `stop()`, for `await using`.                                                                                                                                                                                                                                                                                                                                                |

### Errors

Every error extends `AwsEmulatorError`.

| Error                          | When                                                                                                                                                                                                                                                                         | Properties                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `AwsEmulatorNotRunError`       | The binary couldn't be run, most often because it isn't installed or isn't on `PATH`. The message links AWS's install guide.                                                                                                                                                 | `binary`, and the spawn error as `cause`                       |
| `AwsEmulatorExitError`         | The emulator exited before it started, for instance on an option it doesn't know.                                                                                                                                                                                            | `code`, `signal`, and `output` (its standard output and error) |
| `AwsEmulatorStartTimeoutError` | No startup line within `startTimeoutMs`, so the emulator was killed (`SIGKILL`). Either it needs longer, or it is a release before 1.0.290, which always ends here: the message blames the one the installed version (`--version`) leaves, or names both when it can't tell. | `timeoutMs`, `output`, `version` (`null` when unknown)         |
| `AwsEmulatorFileError`         | A file the startup line names couldn't be read, or lacks the region or a key.                                                                                                                                                                                                | `file`                                                         |
| `AwsEmulatorOptionError`       | An option it can't pass to the emulator: an `idleTimeoutMs` that isn't a positive whole number of seconds, or a `startTimeoutMs` or `stopTimeoutMs` that isn't above 0 and at most 2147483647. The emulator isn't started.                                                   |                                                                |

## Also See

- [`idempotency-keys`](https://www.npmjs.com/package/idempotency-keys) tests its DynamoDB store with this package.
- [AWS Emulator's command line reference](https://docs.aws.amazon.com/emulator/latest/userguide/cli-reference.html), for the options this package sets.
