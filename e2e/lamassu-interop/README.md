# e2e-lamassu-interop

Generates policies, rows and gate calls, and checks that lamassu's TypeScript and Go implementations answer every one the same.

[lamassu](../../tools/lamassu/) has one [specification](../../tools/lamassu/ts/SPEC.md) and an implementation in each language. The shared test vectors hold both to it, on the cases someone thought of and a fixed set of random ones. This package compares the two on policies nobody wrote.

## What it compares

It draws, from fixed seeds:

- **Policies**, from [`@leyman/lamassu-random-policies`](../../tools/lamassu/random-policies/), which lamassu's own test against a reference model draws from too: up to three resources that refer to each other and to themselves, with viewer and row facts of every type, a code rule, views that delegate to one another, and writes with groups, transitions, moves and upserts. One in four has a mistake put in it here, and both implementations must refuse it at the same place in the document, or both accept it.
- **Cases**: four on each valid policy. Each has rows and facts, a principal, and a gate that takes up to ten calls or so of any kind but the `unsafe` ones: reads, scopes, pages and counts over rows that move, and writes that are authorized and applied. A source may be missing, a loader may leave a key out and a value may be of the wrong type, so errors are compared too.

The TypeScript implementation runs each case through its public API, and what it did is written as test vectors, in the format of the specification's section 11. The Go module's own vector tests then run on those files (`-vectors` names their directory). So a case agrees only when every result and error kind does, and with them the loads the gate made, in order, and its audit entries.

The test also checks that every kind of call was answered, that writes had each outcome and that calls failed in each way, a number of times, since two implementations that fail everything agree.

A difference says that one of the two is wrong, not which: the specification decides, and the case then belongs in the shared [test vectors](../../tools/lamassu/test-vectors/) or in a test of the implementation that was wrong. SQL isn't part of this: each implementation tests its translators against Postgres itself.

## Running

```sh
nx run @leyman/e2e-lamassu-interop:test
```

It needs Go, which builds the module's tests into the gitignored `bin/`. The generated files stay in `vectors/<seed>/` for reading a case that failed, whose name is in the output. To hunt for differences, add seeds to [`differential.spec.ts`](./test/integration/differential.spec.ts) and leave them out of the commit.

It is not published, and has no source of its own, only tests.
