# @leyman/seeded-random

Random choices for tests that are the same on every run, from one integer seed.

A test over random inputs needs the same inputs on every run, so that a failure can be repeated and a passing run means the same thing tomorrow. It draws them from a generator that a fixed seed starts, and names the seed when it fails.

`Random` is that generator, with the few choices the generators of this repository's tests are made of. It is for structures drawn part by part, where a later part depends on the earlier ones. For values that should shrink to a small counterexample, use [fast-check](https://fast-check.dev/).

```ts
import { Random } from '@leyman/seeded-random';

const random = new Random(1);

const size = random.below(10); // from 0 to 9
const isNamed = random.chance(30); // true 30% of the time
const color = random.pick(['red', 'green', 'blue']);
const shown = random.some(['id', 'name', 'count'], 50); // each half of the time, in this order
const order = random.shuffle(['id', 'name', 'count']);
const rows = random.several(1, 4, index => ({ id: index })); // from 1 to 4 of them
```

The seed is an integer from 0. Seeds beside each other give unrelated choices, so a test can run the seeds from 0 to 99. How often something happens is always an integer out of 100.

Specs keep the seeds that are known to catch a bug, so a change to the sequence, or to how a method uses it, changes what every one of them tests. Its own tests hold the sequence still.

It is a [Lehmer generator](https://en.wikipedia.org/wiki/Lehmer_random_number_generator) of 31 bits, which is plenty to vary a test and nothing to keep a secret with. It is not published, so only tests may use it. It runs on Node.js 22.12, as the published packages it tests do.
