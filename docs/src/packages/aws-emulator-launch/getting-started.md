---
description: Install aws-emulator-launch and AWS Emulator, and start an emulator for a test suite.
---

# Getting started

## Install

Install AWS Emulator 1.0.290 or later as [AWS describes](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html), so `aws-emulator` is on `PATH`, then the package:

::: code-group

```sh [npm]
npm i -D aws-emulator-launch
```

```sh [pnpm]
pnpm add -D aws-emulator-launch
```

```sh [yarn]
yarn add -D aws-emulator-launch
```

:::

::: tip
aws-emulator-launch is ESM only, and runs in Node.js 22.12 or later.
:::

## Start an emulator for a suite

Start it in a hook, and stop it in the matching one. With [mocha-chain](/packages/mocha-chain/), a helper runs one for the suite that calls it:

```ts
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { awsClientConfig, launchAwsEmulator } from 'aws-emulator-launch';
import { before } from 'mocha-chain';

/**
 * An emulator for the suite it's called in, and a client for it.
 */
export const withDynamoDb = () => {
    const withEmulator = before(async () => {
        const emulator = await launchAwsEmulator();
        const dynamodb = new DynamoDB(awsClientConfig(emulator));
        return { emulator, dynamodb };
    });
    withEmulator.after(async ({ emulator, dynamodb }) => {
        dynamodb.destroy();
        await emulator.stop();
    });
    return withEmulator;
};
```

Keep both hooks inside the function. At the top level of the helper they would belong to the first test file that imports it: with Mocha's `--parallel`, where a process runs several files, the emulator would stop after that file, and the others would find it gone.

An emulator starts in well under a second, so each suite can have its own. A DynamoDB table takes longer: the emulator needs about 3 seconds to make one active. Create it once in an outer suite, and let the suites nested in it share it.

`awsClientConfig()` gives the client the emulator's endpoint, region and keys, trusts only its certificate authority, and fixes every setting the SDK would otherwise read from your environment or `~/.aws/config`, such as `AWS_USE_FIPS_ENDPOINT`.

The emulator starts empty, so tests create the tables and queues they use. Giving each a name of its own means they don't need to clean up after each other.

If `aws-emulator` isn't installed, `launchAwsEmulator` rejects with an `AwsEmulatorNotRunError` that links AWS's install guide. A repository that installs the emulator for you (in a devcontainer, say) can catch it and say how to get it there instead.

## Next steps

- [API](/packages/aws-emulator-launch/reference/api): every option, property and error.
- [Go](/packages/aws-emulator-launch/guides/go): the same for Go tests.
