# @leyman/lamassu-random-policies

Random lamassu policies, with worlds, rows and principals to ask them about, for the tests that compare one implementation with another.

A [lamassu](../ts/) policy can combine a lot: rules that read columns, facts and each other's views, facts matched on the subject, writes with groups and transitions. Mistakes hide where two of those meet, in a policy nobody thought to write a test for. Two tests look for them there, and both draw what they ask from this package:

- [`random-policies.spec.ts`](../ts/test/unit/lib/random-policies.spec.ts) in lamassu holds the gate to a reference model of the [specification](../ts/SPEC.md).
- [`lamassu-interop`](../../../e2e/lamassu-interop/) holds the Go implementation to the TypeScript one.

```ts
import { PolicyGenerator } from '@leyman/lamassu-random-policies';
import { Random } from '@leyman/seeded-random';

const random = new Random(1);
const generator = new PolicyGenerator(random);

const policy = generator.policy();
const world = generator.world(policy);
const principal = generator.principal(policy);
const now = generator.value('timestamp');
```

The same seed gives the same policy, world and principal, so a failure only has to name its seed. `generator.row(resource)` and `generator.newRow(resource)` draw rows to hand in or create, and `random` is still the test's own to draw from.

Everything it draws is valid. The policy type-checks, and the world answers every key those rows can ask for. A test that wants something wrong (a mistake in the policy, a source that is missing, an answer of another type) puts it in itself. So does one that wants a value in another encoding, such as a `bigint`.

One policy and its worlds use four strings, four integers and four times, so that rows, rules and the subject often hold the same value. They are drawn from a list of those that an implementation could get wrong, and some names are ones that every JavaScript object inherits, such as `constructor`.

It doesn't depend on lamassu, whose tests depend on it, so it has the types of its own documents. It is not published.
