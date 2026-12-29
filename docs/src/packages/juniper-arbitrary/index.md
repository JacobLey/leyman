---
description: fast-check arbitraries from Juniper schemas, for property-based tests with typed values that always validate.
---

# Juniper Arbitrary

<ProjectHeader />

A property-based test runs your code on many generated values instead of a few you picked. The generator has to match your schema, so you end up describing the same data twice, and the two can disagree.

`juniper-arbitrary` makes the generator (a [fast-check](https://fast-check.dev/) arbitrary) from the [Juniper](/packages/juniper/) schema itself. Its values have the schema's type, and each one is checked against the schema before your test sees it.

```ts
import * as fc from 'fast-check';
import { numberSchema, objectSchema, stringSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';

const user = objectSchema({
    properties: {
        email: stringSchema().format('email'),
        age: numberSchema().type('integer').minimum(0),
    },
    required: ['email'],
});

await fc.assert(
    fc.property(makeArbitrary(user), value => {
        console.log(value);
        //          ^?
    })
);
```

**[Get started →](/packages/juniper-arbitrary/getting-started)**

## Features

- Generators aim at each keyword, and a validator checks every value, so a generated value always validates.
- The arbitrary is typed as the schema's `SchemaType`.
- A schema nothing matches throws an error with the path to the part responsible.
- Values survive a JSON round trip unchanged, with no `-0`, `undefined` or null-prototype objects.

## Related

<ProjectRelated />
