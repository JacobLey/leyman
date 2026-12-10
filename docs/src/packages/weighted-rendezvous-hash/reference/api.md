---
description: createRendezvousHash, its options and errors, every member of the RendezvousHash it returns (get, nodes, share, moved, update), and the WeightedNode and RendezvousHashOptions types.
---

# API

## `createRendezvousHash(nodes, options?)`

Builds an assignment of keys to weighted nodes.

| Parameter      | Type             | Default | Description                                                                                                                                                                                                                                 |
| -------------- | ---------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `nodes`        | `Iterable<Node>` | —       | Nodes in any order, each a [`WeightedNode`](#weightednode) with any other properties. Names are unique and well-formed Unicode. Sizes are integers from `0` to 2^53 - 1, and at least one is positive. A node of size `0` receives no keys. |
| `options.seed` | `number`         | `0`     | Integer from 0 to 2^32 - 1 that selects an independent hash function.                                                                                                                                                                       |

**Returns** [`RendezvousHash<Node>`](#rendezvoushash-node), typed by the nodes given.

**Throws** `RangeError` when:

- two nodes have the same name,
- a name isn't well-formed Unicode, since a lone surrogate is hashed as U+FFFD and two names could then hash alike,
- a size isn't a non-negative safe integer,
- no node has a positive size,
- or `seed` isn't an integer from 0 to 2^32 - 1.

```ts
import * as weightedRendezvousHash from 'weighted-rendezvous-hash';

// Lists every value the package exports, so the docs build fails until this page covers a new export.
({ createRendezvousHash: 0 }) satisfies Record<keyof typeof weightedRendezvousHash, 0>;
// ---cut---
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash(
    [
        { name: 'cache-a', size: 1, url: 'redis://cache-a:6379' },
        { name: 'cache-b', size: 2, url: 'redis://cache-b:6379' },
    ],
    { seed: 1 }
);
```

## `RendezvousHash<Node>`

What `createRendezvousHash` and `update` return. `Node` is the type of the nodes given, so `get` returns them with all their properties.

### `get(key)`

Returns the node a key is assigned to: the same object that was given in `nodes`, and always one with a positive size. The key is hashed as UTF-8 with [constant-consistent-hash](/packages/constant-consistent-hash/)'s [`hashKey`](/packages/constant-consistent-hash/reference/api#hashkey-key-options), so like there, a lone surrogate in a key is hashed as U+FFFD. Each node of size `size` gets a key with probability `size` / total size.

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash([
    { name: 'cache-a', size: 1, url: 'redis://cache-a:6379' },
    { name: 'cache-b', size: 2, url: 'redis://cache-b:6379' },
]);
// ---cut---
const { url } = servers.get('00000000-0000-4000-8000-000000000000');
//      ^?
```

### `nodes`

The nodes with a positive size, sorted by name, as a `readonly Node[]`. Nodes of size `0` are left out.

### `share(name)`

Returns the fraction of keys assigned to a node: its size divided by the total size, so `0` for a node of size `0`.

**Throws** `RangeError` for a name that no node given has, so a mistyped name isn't read as a node of size `0`.

### `moved(next)`

Returns the expected fraction of keys, between `0` and `1`, that `next` assigns to a different node than this hash does. It is computed from the sizes and seeds, without looking up any keys.

`next` is usually from `update()`, so it has the same seed. Then the result is exactly `0` when the nodes with a positive size keep their names and proportions. With a different seed, the two assignments are independent, and the result is one minus the chance that both assign a key to the same node.

**Throws** `TypeError` when `next` wasn't built by `createRendezvousHash` or `update` from the same installed copy of weighted-rendezvous-hash, such as a copy of the object, or a hash from another copy of the package.

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash([
    { name: 'cache-a', size: 1 },
    { name: 'cache-b', size: 2 },
]);
// ---cut---
const next = servers.update([...servers.nodes, { name: 'cache-c', size: 1 }]);
servers.moved(next); // about 0.25, the share cache-c takes
```

### `update(nodes)`

Builds the assignment for a new list of nodes, with the same seed: the same as calling `createRendezvousHash(nodes, { seed })`. The nodes' type can change too, as `update` returns a `RendezvousHash` typed by the nodes it is given. It validates and throws the same as `createRendezvousHash`. The hash it is called on is left as it was.

When nodes change, a key either stays on its node or moves to a node whose size grew by a larger factor than its own node's, where an added node grows by an infinite factor and a removed node by 0. Any update moves less than twice the minimum fraction of keys. See [Change the nodes](/packages/weighted-rendezvous-hash/getting-started#change-the-nodes).

## Types

### `WeightedNode`

The shape every node has: `{ readonly name: string; readonly size: number }`. `name` identifies the node, so keys follow names rather than positions in the list. `size` is a non-negative safe integer, and only the proportions between sizes matter.

### `RendezvousHashOptions`

The `options` of `createRendezvousHash`: `{ readonly seed?: number }`.
