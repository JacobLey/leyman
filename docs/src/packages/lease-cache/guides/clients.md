---
description: Connect lease-cache to ioredis, iovalkey, node-redis or Valkey GLIDE, and limit how long a read waits when Valkey is down.
---

# Clients

The cache only needs `eval`, so it works with any Valkey or Redis client. Each of these is tested against Valkey, with the options shown. Those options limit how long a command waits [when Valkey is down](#when-valkey-is-down).

**ioredis** and **iovalkey** (the Valkey community's fork of ioredis) fit as they are, `Redis` and `Cluster` alike:

```ts
import { Redis } from 'iovalkey'; // or 'ioredis'
import { LeaseCache } from 'lease-cache';

const cache = new LeaseCache({
    connection: new Redis('redis://valkey:6379', { commandTimeout: 500 }),
    prefix: 'users',
    ttlMs: 60_000,
    leaseMs: 5000,
    pollMs: 50,
    waitMs: 2000,
});
```

**node-redis** (`redis`) takes keys and arguments in an options object:

```ts
/// <reference types="node" />
// ---cut---
import type { LeaseCacheConnection } from 'lease-cache';
import { createClient } from 'redis';

const client = createClient({
    url: 'redis://valkey:6379',
    // How long a command waits to be sent
    commandOptions: { timeout: 500 },
    // Closes a connection that stays silent, which the pings prevent while Valkey answers, then connects again
    pingInterval: 1000,
    socket: { socketTimeout: 2000, reconnectStrategy: retries => Math.min(retries * 50, 2000) },
});
// node-redis throws a connection error nobody listens to
client.on('error', console.error);
await client.connect();
const connection: LeaseCacheConnection = {
    eval: async (script, numKeys, ...args) => {
        const strings = args.map(String);
        return client.eval(script, {
            keys: strings.slice(0, numKeys),
            arguments: strings.slice(numKeys),
        });
    },
};
```

**Valkey GLIDE** (`@valkey/valkey-glide`) runs scripts through `Script` objects, which it loads once and then runs by hash (`EVALSHA`). Keep one per script, since each must be released:

```ts
import { GlideClient, Script } from '@valkey/valkey-glide';
import type { LeaseCacheConnection } from 'lease-cache';

const client = await GlideClient.createClient({
    addresses: [{ host: 'valkey', port: 6379 }],
    requestTimeout: 500,
});
// lease-cache uses a handful of fixed scripts, so these live as long as the client
const scripts = new Map<string, Script>();
const connection: LeaseCacheConnection = {
    eval: async (code, numKeys, ...args) => {
        let script = scripts.get(code);
        if (!script) {
            script = new Script(code);
            scripts.set(code, script);
        }
        const strings = args.map(String);
        return client.invokeScript(script, {
            keys: strings.slice(0, numKeys),
            args: strings.slice(numKeys),
        });
    },
};
```

On a cluster, use the client's cluster mode (ioredis's `Cluster`, node-redis's `createCluster`, `GlideClusterClient`): each key's value, lease and stale value share a hash tag, so they live on the same node. For the tag to work, a key can't be empty or start with `}` ([`LeaseCacheKeyError`](/packages/lease-cache/reference/api#errors)), and the prefix can't contain `{` ([`LeaseCachePrefixError`](/packages/lease-cache/reference/api#errors)). The tests only cover a single server.

A `Cluster` from ioredis or iovalkey makes a command wait until the cluster is ready, which `commandTimeout` doesn't limit. Turn its offline queue off, and wait for `ready` before the first read:

```ts
/// <reference types="node" />
// ---cut---
import { once } from 'node:events';
import { Cluster } from 'ioredis';

const connection = new Cluster([{ host: 'valkey', port: 6379 }], {
    enableOfflineQueue: false,
    redisOptions: { commandTimeout: 500 },
});
await once(connection, 'ready');
```

## When Valkey is down

A read rejects with [`LeaseCacheUnavailableError`](/packages/lease-cache/reference/api#errors) when Valkey fails, or with [`onUnavailable`](/packages/lease-cache/reference/api#new-leasecache-options) loads the value without caching it. Either way, the cache only knows that Valkey failed once its client says so, and by default most clients wait for Valkey to come back first. Until they give up, the read hangs.

| Client            | By default, while Valkey is down                                                                                                                        | Option                                                                   |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| ioredis, iovalkey | A command waits for 20 reconnections: over a minute with ioredis 6, 10 seconds with iovalkey. If Valkey accepts it but never answers, it waits forever. | `commandTimeout`                                                         |
| node-redis        | A command waits 5 seconds to be sent. If Valkey accepts it but never answers, it waits forever.                                                         | `commandOptions.timeout`, and `socket.socketTimeout` with `pingInterval` |
| Valkey GLIDE      | A command fails after 250 ms.                                                                                                                           | `requestTimeout`                                                         |

Pick a limit well above how long Valkey takes to answer, and below how long a caller can wait. To skip a node for a while after it fails, rather than wait out the limit on every read, put a circuit breaker in front, as the [read-through cache demo](/demos/read-through-cache/) does.
