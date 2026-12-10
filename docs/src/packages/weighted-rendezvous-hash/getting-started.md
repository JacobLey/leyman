---
description: Install weighted-rendezvous-hash, assign keys to named nodes of different sizes, change the nodes and see how many keys move, and choose a seed.
---

# Getting started

## Install

::: code-group

```sh [npm]
npm i weighted-rendezvous-hash
```

```sh [pnpm]
pnpm add weighted-rendezvous-hash
```

```sh [yarn]
yarn add weighted-rendezvous-hash
```

:::

::: tip
weighted-rendezvous-hash is ESM only and runs in Node.js 22.12 or later. Its one dependency, [constant-consistent-hash](/packages/constant-consistent-hash/), is installed with it. From CommonJS, load it with `await import('weighted-rendezvous-hash')`.
:::

## Assign keys to nodes

`createRendezvousHash(nodes)` takes nodes with a unique `name` and a `size`, in any order. Sizes are integers, and only their proportions matter: here `cache-b` gets half of the keys, and the other two a quarter each. Anything else on a node, such as a URL, is kept, and `get(key)` returns the node object you passed in.

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash([
    { name: 'cache-a', size: 1, url: 'redis://cache-a:6379' },
    { name: 'cache-b', size: 2, url: 'redis://cache-b:6379' },
    { name: 'cache-c', size: 1, url: 'redis://cache-c:6379' },
]);

const server = servers.get('00000000-0000-4000-8000-000000000000');
//    ^?

servers.share('cache-b'); // 0.5
```

Keys follow names, not positions, so every client that builds the hash from the same names and sizes places every key the same way, whatever order it lists them in. `nodes` lists the nodes back, sorted by name.

## Change the nodes

`update(nodes)` builds the hash for a new list of nodes, with the same options. The old hash keeps working, so you can compare the two before switching. `moved(next)` returns the share of keys that are expected to land on a different node:

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash([
    { name: 'cache-a', size: 1 },
    { name: 'cache-b', size: 2 },
    { name: 'cache-c', size: 1 },
]);

// cache-b is removed: only its keys move, half of them
const removed = servers.update(servers.nodes.filter(node => node.name !== 'cache-b'));
servers.moved(removed); // 0.5

// cache-a doubles, from 1/4 of the keys to 2/5: it only takes keys
const grown = servers.update(
    servers.nodes.map(node => (node.name === 'cache-a' ? { ...node, size: 2 } : node))
);
servers.moved(grown); // about 0.15
```

When one node changes at a time, a node that is added or grows only takes keys from the others, and a node that is removed or shrinks only gives its keys away, so the move is the smallest possible. More generally, a key only moves to a node whose size grew by a larger factor than its own node's, where an added node counts as growing by an infinite factor and a removed node by 0. So when one update changes several nodes, a node that grows can still give keys to a node that grew by more, or was added. Even then, the update moves less than twice the minimum, and `moved()` gives the exact expected share either way.

A node of size `0` gets no keys, and places keys the same as leaving it out, but `share()` still knows its name and returns `0`. A name that no node was given throws a `RangeError`, so a typo isn't read as an empty node.

Clients only agree on where a key goes once they use the same list. While a change rolls out, clients with the old list and clients with the new one disagree on the keys that move, the share `moved()` reports.

## Choose a seed

`seed`, an integer from 0 to 2^32 - 1 that defaults to `0`, selects an independent hash function, so the same nodes place keys differently under each seed:

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const nodes = [
    { name: 'cache-a', size: 1 },
    { name: 'cache-b', size: 2 },
    { name: 'cache-c', size: 1 },
];

const servers = createRendezvousHash(nodes, { seed: 1 });
servers.moved(createRendezvousHash(nodes)); // 0.625
```

`update()` keeps the seed. Changing it places every key independently of before, so most keys move, and `moved()` between two seeds says how many: one minus the chance that both pick the same node.

## Next steps

- [API](/packages/weighted-rendezvous-hash/reference/api): `createRendezvousHash`, every member of the hash it returns, its errors and the exported types.
- [constant-consistent-hash](/packages/constant-consistent-hash/): constant-time lookups, for buckets numbered `0` to `n - 1` that are only added and removed at the end.
- [Read-through cache demo](/demos/read-through-cache/): a sharded Valkey cache that resizes its servers with this package.
