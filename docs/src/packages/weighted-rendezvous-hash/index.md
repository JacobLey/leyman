---
description: Weighted rendezvous hashing, where nodes can be added, removed or resized anywhere and each gets a share of keys in proportion to its size.
---

# weighted-rendezvous-hash

<ProjectHeader />

Spreading keys over a set of servers (cache nodes, database shards, workers) means every client has to pick the same server for a key. When a server is added, removed or given more capacity, as few keys as possible should move, since each move is a cache miss or data to copy.

Rendezvous hashing (also called highest random weight hashing) scores every node for a key and picks the highest score. A node's score doesn't depend on the other nodes, so a node can be added or removed anywhere in the list, and only the keys it wins or held move. Ideally each node also gets keys in proportion to its size, so a server with twice the memory holds twice as many keys.

weighted-rendezvous-hash gives each node a name and a size, and sends a key to a node with probability size / total size, exactly. The result only depends on the nodes you pass in, in any order, so there is no ring or table to build and no history for clients to keep in sync:

```ts
import { createRendezvousHash } from 'weighted-rendezvous-hash';

const servers = createRendezvousHash([
    { name: 'cache-a', size: 1, url: 'redis://cache-a:6379' },
    { name: 'cache-b', size: 2, url: 'redis://cache-b:6379' },
    { name: 'cache-c', size: 1, url: 'redis://cache-c:6379' },
]);

servers.get('00000000-0000-4000-8000-000000000000').url; // 'redis://cache-a:6379'

// Add a server: keys only move to cache-d
const next = servers.update([
    ...servers.nodes,
    { name: 'cache-d', size: 2, url: 'redis://cache-d:6379' },
]);
servers.moved(next); // about 1/3, the share cache-d takes
```

**[Get started →](/packages/weighted-rendezvous-hash/getting-started)**

## Features

- Any node can be added, removed or resized. When one node changes, a node that is added or grows only takes keys, and a node that is removed or shrinks only gives them up.
- An update that changes several nodes at once still moves less than twice the minimum number of keys, and `moved()` gives the share of keys to expect to move before you roll it out.
- Only the proportions of sizes matter, so sizes of 1, 2 and 3 place keys the same as 1000, 2000 and 3000. A node of size `0` gets no keys, the same as leaving it out.
- `get()` returns the node object you passed in, so a URL or connection kept on it comes back with it, typed.
- A `seed` selects an independent hash function, and `update()` keeps it.

The [read-through cache demo](/demos/read-through-cache/) uses it to spread keys over several Valkey servers, and resizes them while the cache runs.

## Limits

A lookup scores every node, so it takes time in proportion to the number of nodes. Each node costs a hash, and each distinct size a logarithm, so nodes that share a size are cheaper to look up than nodes that all differ.

Keys and node names are hashed with [constant-consistent-hash](/packages/constant-consistent-hash/)'s key hash, which is fast rather than cryptographic. It spreads keys you generate, such as UUIDs, evenly, but isn't meant for keys an attacker chooses.

It is only implemented in TypeScript. Scores use a floating point logarithm, which languages don't all round the same way, so unlike constant-consistent-hash there is no specification for other languages to follow.

## Choosing between this and constant-consistent-hash

Both packages place keys without any stored state, with the same key hash, and this package depends on [constant-consistent-hash](/packages/constant-consistent-hash/) for it. They differ in how nodes are identified.

constant-consistent-hash numbers buckets `0` to `n - 1`, gives each the same share, and only adds or removes them at the end. In exchange, a lookup takes constant time, and adding a bucket moves the minimum number of keys, all into the new bucket. It suits shards that grow by adding one more.

weighted-rendezvous-hash takes named nodes of any size, any of which can be added, removed or resized. A lookup takes time in proportion to the number of nodes, and an update moves less than twice the minimum. It suits a set of servers where any one can fail or be replaced, or where servers have different capacities.

With constant-consistent-hash, a bucket taken out of the middle has to be redirected in your own code, and a larger node needs several bucket numbers. If you would need either, use this package instead.

## Compared to

|                 | weighted-rendezvous-hash             | Hash ring ([hashring](https://www.npmjs.com/package/hashring)) | [constant-consistent-hash](/packages/constant-consistent-hash/) |
| --------------- | ------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------- |
| Lookup          | O(n)                                 | O(log n)                                                       | O(1)                                                            |
| Memory          | nodes                                | virtual nodes                                                  | none                                                            |
| Change any node | ✅                                   | ✅                                                             | ❌ (end only)                                                   |
| Keys moved      | < 2x minimal, predicted by `moved()` | ~minimal, up to ~2x on resizes                                 | minimal                                                         |
| Balance         | exact                                | depends on virtual nodes                                       | exact                                                           |

A hash ring looks keys up faster when there are many nodes, but needs many virtual nodes per node to balance evenly.

## Related

<ProjectRelated />
