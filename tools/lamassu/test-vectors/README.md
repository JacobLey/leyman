# lamassu-test-vectors

Test vectors shared by every lamassu implementation: policies, worlds, requests, and the verdicts and loader calls each must produce.

Each implementation runs them in its own tests, so every one is checked against the [specification](../SPEC.md) itself rather than against another implementation.

```ts
import testVectors from '@leyman/lamassu-test-vectors/test-vectors.json' with { type: 'json' };

console.log(testVectors.specVersion);
```

It is not published, and should not be depended on by published code.
