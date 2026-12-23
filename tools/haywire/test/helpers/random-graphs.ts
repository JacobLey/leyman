import type { Binding, Container, GenericHaywireId, Module } from 'haywire';
import { setImmediate } from 'node:timers/promises';
import { expect } from '@leyman/expect';
import {
    bind,
    createContainer,
    createModule,
    eagerRequestScope,
    eagerSingletonScope,
    identifier,
    isolatedRequestScope,
    requestScope,
    singletonScope,
    transientScope,
} from 'haywire';

const scopes = {
    transient: transientScope,
    request: requestScope,
    'eager-request': eagerRequestScope,
    singleton: singletonScope,
    'eager-singleton': eagerSingletonScope,
    isolated: isolatedRequestScope,
} as const;
type ScopeName = keyof typeof scopes;
const scopeNames = Object.keys(scopes) as ScopeName[];

/**
 * Whether a dependency is on a supplier, and which.
 */
type Supplier = { readonly propagateScope: boolean; readonly sync: boolean } | null;

interface Edge {
    /**
     * Index of the node depended on.
     */
    readonly to: number;
    readonly isDeferred: boolean;
    readonly supplier: Supplier;
}

interface NodeBinding {
    readonly name: string;
    /**
     * Index of the node it is for.
     */
    readonly node: number;
    readonly scope: ScopeName;
    readonly isAsync: boolean;
    /**
     * Turns of the event loop an async provider takes, so providers finish in a random order.
     */
    readonly turns: number;
    /**
     * Which call of the provider throws, `0` for none.
     */
    readonly failsOnCall: number;
    /**
     * Whether the provider calls the async suppliers it is given.
     */
    readonly callsSuppliers: boolean;
    readonly edges: readonly Edge[];
}

/**
 * An id: one binding, or a list with one or more.
 */
interface GraphNode {
    readonly isList: boolean;
    readonly bindings: readonly NodeBinding[];
}

export type Graph = readonly GraphNode[];

/**
 * What every provider returns: which binding it is of, and what it was given.
 */
export interface Instance {
    readonly binding: NodeBinding;
    readonly parameters: readonly unknown[];
}

export interface GraphOptions {
    /**
     * Whether a node can depend on itself and on earlier ones, rather than only on later ones.
     */
    readonly isCyclic: boolean;
    /**
     * Whether some providers throw once.
     */
    readonly canFail: boolean;
    /**
     * Whether some providers call the async suppliers they are given, rather than only keep them.
     */
    readonly canSupply: boolean;
}

/**
 * Random integers from a seed (Lehmer's generator).
 *
 * @param seed - positive integer
 * @returns function that returns an integer from 0 up to, not including, `limit`
 */
const createRandom = (seed: number): ((limit: number) => number) => {
    const modulus = 2 ** 31 - 1;
    let state = seed;
    const advance = (): number => {
        state = (state * 48_271) % modulus;
        return state;
    };
    // The first numbers of small seeds are close together
    for (let skipped = 0; skipped < 4; ++skipped) {
        advance();
    }
    return limit => Math.floor((advance() / modulus) * limit);
};

const randomGraph = (seed: number, { isCyclic, canFail, canSupply }: GraphOptions): Graph => {
    const random = createRandom(seed);
    const pick = <T>(values: readonly T[]): T => values[random(values.length)]!;
    // Few when providers call suppliers, so that a supplier often leads back to the provider that calls it
    const nodeCount = 2 + random(canSupply ? 2 : 5);
    const asyncOutOfTen = pick([0, 3, 6]);
    // A request starts with its eager values. If creating one calls a supplier that starts another request for it, that never
    // ends, whatever the container does.
    const names = canSupply ? scopeNames.filter(name => name !== 'eager-request') : scopeNames;

    const randomEdge = (from: number): Edge => {
        const to = isCyclic ? random(nodeCount) : from + 1 + random(nodeCount - from - 1);
        return {
            to,
            isDeferred: random(10) < 3,
            supplier:
                random(10) < 4 ? { sync: random(2) === 0, propagateScope: random(2) === 0 } : null,
        };
    };

    return Array.from({ length: nodeCount }, (_node, node) => {
        const isList = random(5) === 0;
        const isLeaf = !isCyclic && node === nodeCount - 1;
        const bindings = Array.from({ length: isList ? 1 + random(3) : 1 }, (_binding, index) => ({
            node,
            name: isList ? `${node}[${index}]` : String(node),
            scope: pick(names),
            isAsync: random(10) < asyncOutOfTen,
            turns: random(3),
            failsOnCall: canFail && random(4) === 0 ? 1 + random(2) : 0,
            callsSuppliers: canSupply && random(2) === 0,
            edges: Array.from({ length: isLeaf ? 0 : random(4) }, () => randomEdge(node)),
        }));
        return { isList, bindings };
    });
};

/**
 * Await a promise, failing if it never settles. Counts turns of the event loop, which is all that providers wait for.
 *
 * @param promise - promise of a request
 * @returns its value
 * @rejects {Error} when it hasn't settled, or with its own reason
 */
export const settle = async <T>(promise: Promise<T>): Promise<T> => {
    const outOfTurns = Symbol('out of turns');
    const stop = new AbortController();
    const waitTurns = async (): Promise<typeof outOfTurns> => {
        for (let turn = 0; turn < 500 && !stop.signal.aborted; ++turn) {
            await setImmediate();
        }
        return outOfTurns;
    };
    try {
        const result = await Promise.race([promise, waitTurns()]);
        if (result === outOfTurns) {
            throw new Error('Never settled');
        }
        return result;
    } finally {
        stop.abort();
    }
};

/**
 * Only known at runtime which node a binding is for, so its type promises nothing.
 */
type GraphBinding = Binding<any, [], boolean>;

/**
 * A container built from a graph, recording what it creates and disposes.
 */
export class BuiltGraph {
    readonly #container: Container<never>;
    readonly #ids: readonly GenericHaywireId[];
    readonly #created: Instance[] = [];
    /**
     * What came of the async suppliers that providers called.
     */
    readonly #supplied: Promise<PromiseSettledResult<unknown>[]>[] = [];
    /**
     * Singletons in the order they were disposed.
     */
    public readonly disposed: Instance[] = [];

    public constructor(graph: Graph, { isSync }: { readonly isSync: boolean }) {
        this.#ids = graph.map(({ isList }, node) => {
            const id = identifier<Instance>(`node ${node}`);
            return isList ? id.list() : id;
        });
        const [first, ...others] = graph
            .flatMap(({ bindings }) => bindings)
            .map(binding => this.#bind(binding, binding.isAsync && !isSync));
        let module: Module<any, any, any, boolean> = createModule(first!);
        for (const binding of others) {
            module = module.addBinding(binding);
        }
        this.#container = createContainer(module as never);
    }

    /**
     * Every singleton created so far.
     *
     * @returns instances of singleton bindings
     */
    public get singletons(): readonly Instance[] {
        return this.#created.filter(({ binding }) => binding.scope.endsWith('singleton'));
    }

    public isAccepted(): boolean {
        try {
            this.#container.check();
            return true;
        } catch {
            return false;
        }
    }

    public async get(node: number): Promise<unknown> {
        return settle(this.#container.getAsync(this.#ids[node] as never));
    }

    /**
     * Request every node at once, again and again until every request succeeds. Each provider throws at most once, so
     * that ends.
     *
     * @returns the value of every node, from the same round, and the errors of the rounds before
     */
    public async getAllWithRetries(): Promise<{ errors: unknown[]; values: unknown[] }> {
        const errors: unknown[] = [];
        while (true) {
            const requests = await Promise.allSettled(
                this.#ids.keys().map(async node => this.get(node))
            );
            const failures = requests.filter(request => request.status === 'rejected');
            if (failures.length === 0) {
                const successes = requests.filter(request => request.status === 'fulfilled');
                return { errors, values: successes.map(({ value }) => value) };
            }
            errors.push(...failures.map(({ reason }): unknown => reason));
        }
    }

    /**
     * Wait for every async supplier that a provider called.
     *
     * @returns errors of those that failed
     */
    public async finishSupplying(): Promise<unknown[]> {
        const results = await settle(Promise.all(this.#supplied));
        return results
            .flat()
            .filter(result => result.status === 'rejected')
            .map(({ reason }): unknown => reason);
    }

    public async dispose(): Promise<void> {
        await settle(this.#container.disposeAsync());
    }

    /**
     * Call the async suppliers a provider was given. Not the sync ones, which refuse when they lead back to a value that
     * is still being created, and fail what they created on the way there.
     *
     * @param binding - binding of the provider
     * @param parameters - what the provider was given
     */
    #callSuppliers(binding: NodeBinding, parameters: readonly unknown[]): void {
        const calls = parameters.filter((_parameter, index) => {
            const { isDeferred, supplier } = binding.edges[index]!;
            return !isDeferred && supplier?.sync === false;
        }) as (() => Promise<unknown>)[];
        this.#supplied.push(Promise.allSettled(calls.map(async supply => supply())));
    }

    #bind(binding: NodeBinding, isAsync: boolean): GraphBinding {
        let calls = 0;
        const create = (parameters: readonly unknown[]): AsyncDisposable & Instance => {
            ++calls;
            if (calls === binding.failsOnCall) {
                throw new Error(`${binding.name} failed`);
            }
            if (binding.callsSuppliers) {
                this.#callSuppliers(binding, parameters);
            }
            const instance = {
                binding,
                parameters,
                [Symbol.asyncDispose]: async () => {
                    this.disposed.push(instance);
                },
            };
            this.#created.push(instance);
            return instance;
        };

        const builder = bind(this.#ids[binding.node]!).withDependencies(
            binding.edges.map(({ to, isDeferred, supplier }) => {
                const plain = this.#ids[to]!;
                // Overloaded by whether it is sync, which is random here
                const id: GenericHaywireId = supplier ? plain.supplier(supplier as never) : plain;
                return isDeferred ? id.deferred() : id;
            })
        );
        const provided = isAsync
            ? builder.withAsyncProvider(async (...parameters) => {
                  for (let turn = 0; turn < binding.turns; ++turn) {
                      await setImmediate();
                  }
                  return create(parameters);
              })
            : builder.withProvider((...parameters) => create(parameters));
        return provided.scoped(scopes[binding.scope]) as unknown as GraphBinding;
    }
}

/**
 * Find singletons disposed before one whose binding depends on theirs, unless theirs depends on that one too.
 *
 * @param graph - graph they were created from
 * @param disposed - singletons in the order they were disposed
 * @returns description of each pair in the wrong order
 */
export const disposedTooEarly = (graph: Graph, disposed: readonly Instance[]): string[] => {
    const reachableFrom = (binding: NodeBinding): ReadonlySet<NodeBinding> => {
        const reached = new Set<NodeBinding>();
        const visit = ({ edges }: NodeBinding): void => {
            const dependencies = edges.flatMap(({ to }) => graph[to]!.bindings);
            for (const dependency of dependencies) {
                if (reached.has(dependency)) {
                    continue;
                }

                reached.add(dependency);
                visit(dependency);
            }
        };
        visit(binding);
        return reached;
    };
    const singletons = disposed.map(({ binding }) => ({
        binding,
        reached: reachableFrom(binding),
    }));
    return singletons.flatMap((dependency, index) =>
        singletons
            .slice(index + 1)
            .filter(
                dependent =>
                    dependent.reached.has(dependency.binding) &&
                    !dependency.reached.has(dependent.binding)
            )
            .map(dependent => `${dependency.binding.name} before ${dependent.binding.name}`)
    );
};

type Cache = Map<NodeBinding, Instance>;

/**
 * What a graph's container does, by its rules alone: each scope keeps a value for as long as it lasts, and eager values are
 * created first.
 *
 * Deferred dependencies are created right away, which only makes a difference in a cycle, and a model without promises
 * can't have those.
 */
export class GraphModel {
    readonly #graph: Graph;
    readonly #isSync: boolean;
    readonly #singletons: Cache = new Map();

    public constructor(graph: Graph, { isSync }: { readonly isSync: boolean }) {
        this.#graph = graph;
        this.#isSync = isSync;
        const request: Cache = new Map();
        const eagerSingletons = graph
            .flatMap(({ bindings }) => bindings)
            .filter(({ scope }) => scope === 'eager-singleton');
        for (const binding of eagerSingletons) {
            this.#createEager([binding], request, true);
            this.#create(binding, request, request);
        }
    }

    public get(node: number): unknown {
        return this.#request(node, true);
    }

    /**
     * Start a new request.
     *
     * @param node - index of the requested node
     * @param canWait - whether it can wait for async eager values, which a sync supplier can't
     * @returns the node's value
     */
    #request(node: number, canWait: boolean): unknown {
        const request: Cache = new Map();
        this.#createEager(this.#graph[node]!.bindings, request, canWait);
        return this.#createNode(node, request, request);
    }

    /**
     * Whether creating a value takes an async provider. A singleton that already exists doesn't.
     *
     * @param binding - binding to create
     * @returns whether a sync supplier can't create it
     */
    #needsAsync(binding: NodeBinding): boolean {
        if (this.#isSync || this.#singletons.has(binding)) {
            return false;
        }
        return (
            binding.isAsync ||
            binding.edges.some(
                ({ to, supplier }) =>
                    !supplier && this.#graph[to]!.bindings.some(other => this.#needsAsync(other))
            )
        );
    }

    #create(binding: NodeBinding, request: Cache, isolated: Cache): Instance {
        const caches: Record<ScopeName, Cache> = {
            request,
            isolated,
            'eager-request': request,
            singleton: this.#singletons,
            'eager-singleton': this.#singletons,
            transient: new Map(),
        };
        const cache = caches[binding.scope];
        const existing = cache.get(binding);
        if (existing) {
            return existing;
        }
        const instance: Instance = {
            binding,
            parameters: binding.edges.map(({ to, supplier }) => {
                if (!supplier) {
                    return this.#createNode(to, request, isolated);
                }
                const shared = binding.scope === 'isolated' ? isolated : request;
                return supplier.propagateScope
                    ? () => this.#createNode(to, shared, new Map())
                    : () => this.#request(to, !supplier.sync);
            }),
        };
        cache.set(binding, instance);
        return instance;
    }

    #createNode(node: number, request: Cache, isolated: Cache): unknown {
        const { isList, bindings } = this.#graph[node]!;
        const instances = bindings.map(binding => this.#create(binding, request, isolated));
        return isList ? instances : instances[0];
    }

    /**
     * Create the eager request values that a request can reach, also through suppliers that share it.
     *
     * @param bindings - requested bindings
     * @param request - values of the request, added to
     * @param canWait - whether to create those that take an async provider too. Otherwise an async supplier creates them when
     * it is called.
     */
    #createEager(bindings: readonly NodeBinding[], request: Cache, canWait: boolean): void {
        const eager = new Set<NodeBinding>();
        const collect = (binding: NodeBinding): void => {
            const shared = binding.edges.filter(
                ({ supplier }) => supplier?.propagateScope !== false
            );
            const dependencies = shared.flatMap(({ to }) => this.#graph[to]!.bindings);
            for (const dependency of dependencies) {
                eager.add(dependency);
                collect(dependency);
            }
        };
        for (const binding of bindings) {
            collect(binding);
        }
        for (const binding of eager) {
            if (binding.scope === 'eager-request' && (canWait || !this.#needsAsync(binding))) {
                this.#create(binding, request, request);
            }
        }
    }
}

/**
 * Describes values with everything reachable from them, awaiting deferred dependencies. Each instance gets a number when it is
 * first seen, so two descriptions are only equal when the same instances are shared in the same places.
 */
export class ValueDescriber {
    readonly #graph: Graph;
    readonly #numbers = new Map<unknown, number>();
    #supplierCalls: number;

    /**
     * Start with no instance seen.
     *
     * @param graph - graph the values were created from
     * @param supplierCalls - how many suppliers to call, each twice. What they return has suppliers too, so it has to end.
     */
    public constructor(graph: Graph, supplierCalls: number) {
        this.#graph = graph;
        this.#supplierCalls = supplierCalls;
    }

    public async describe(value: unknown, node: number): Promise<string> {
        const { isList, bindings } = this.#graph[node]!;
        const values = isList ? (value as unknown[]) : [value];
        expect(values).to.have.length(bindings.length);
        const described: string[] = [];
        for (const [index, binding] of bindings.entries()) {
            described.push(await this.#describeInstance(values[index], binding));
        }
        return described.join(' + ');
    }

    async #describeInstance(value: unknown, binding: NodeBinding): Promise<string> {
        const existing = this.#numbers.get(value);
        if (existing !== undefined) {
            return `#${existing}`;
        }
        expect(value).to.have.property('binding', binding);
        const number = this.#numbers.size;
        this.#numbers.set(value, number);

        const { parameters } = value as Instance;
        const described: string[] = [];
        for (const [index, { to, supplier }] of binding.edges.entries()) {
            const parameter = await settle(Promise.resolve(parameters[index]));
            if (!supplier) {
                described.push(await this.describe(parameter, to));
            } else if (this.#supplierCalls > 0) {
                --this.#supplierCalls;
                const supply = parameter as () => unknown;
                for (let call = 0; call < 2; ++call) {
                    const supplied = await settle(Promise.resolve(supply()));
                    described.push(await this.describe(supplied, to));
                }
            }
        }
        return `${binding.name}#${number}(${described.join(', ')})`;
    }
}

/**
 * Find values shared where their scope says they aren't, or created again where it says they are shared, without calling
 * suppliers:
 *
 * - A singleton is one instance.
 * - A request-scoped value is one instance in a request. Those a singleton holds may be of the request that created it. An
 *   isolated one isn't checked, as a request-scoped value created in a supplier's call brings that call's instance along.
 * - A transient value is a new instance for every dependent, except on a cycle. What it leads to is given that same instance.
 *
 * @param graph - graph the value was created from
 * @param value - value of one request
 * @param node - index of the requested node
 * @returns description of each value that breaks a rule
 */
export const brokenSharing = async (
    graph: Graph,
    value: unknown,
    node: number
): Promise<string[]> => {
    interface Held {
        readonly value: unknown;
        readonly node: number;
    }
    // What each instance or list holds
    const contents = new Map<unknown, readonly Held[]>();
    const instances: Instance[] = [];
    const visit = async (held: Held): Promise<void> => {
        if (contents.has(held.value)) {
            return;
        }
        const { isList } = graph[held.node]!;
        if (isList && Array.isArray(held.value)) {
            contents.set(
                held.value,
                held.value.map((element: unknown) => ({ value: element, node: held.node }))
            );
        } else {
            const instance = held.value as Instance;
            instances.push(instance);
            const { edges } = instance.binding;
            const parameters = await Promise.all(
                instance.parameters.map(async parameter => settle(Promise.resolve(parameter)))
            );
            contents.set(
                instance,
                edges
                    .map(({ to, supplier }, index) => ({
                        supplier,
                        node: to,
                        value: parameters[index],
                    }))
                    .filter(({ supplier }) => !supplier)
            );
        }
        for (const next of contents.get(held.value)!) {
            await visit(next);
        }
    };
    await visit({ value, node });

    const reachableFrom = (
        start: unknown,
        isFollowed: (from: unknown) => boolean
    ): Set<unknown> => {
        const reached = new Set<unknown>();
        const pending = [start];
        while (pending.length > 0) {
            const from = pending.pop();
            const held = isFollowed(from) ? contents.get(from)! : [];
            const added = held.map(({ value: next }) => next).filter(next => !reached.has(next));
            for (const next of added) {
                reached.add(next);
                pending.push(next);
            }
        }
        return reached;
    };
    const isSingleton = (from: unknown): boolean =>
        !Array.isArray(from) && (from as Instance).binding.scope.endsWith('singleton');
    const createdAgain = (found: readonly Instance[]): Instance[] =>
        found.filter((instance, index) =>
            found.slice(0, index).some(({ binding }) => binding === instance.binding)
        );

    const inRequest = reachableFrom(value, from => !isSingleton(from)).add(value);
    const sharedTransients = instances
        .filter(({ binding }) => binding.scope === 'transient')
        .filter(instance => {
            const reached = reachableFrom(instance, () => true);
            const holders = [...contents].flatMap(([holder, held]) =>
                held.filter(({ value: other }) => other === instance).map(() => holder)
            );
            // A cycle through a list is given the whole list again, which stays its one holder
            return holders.filter(holder => !reached.has(holder)).length > 1;
        });
    return [
        ...createdAgain(instances.filter(instance => isSingleton(instance))).map(
            ({ binding }) => `${binding.name} is created again`
        ),
        ...createdAgain(
            instances.filter(
                instance => inRequest.has(instance) && instance.binding.scope.endsWith('request')
            )
        ).map(({ binding }) => `${binding.name} is created again in the request`),
        ...sharedTransients.map(({ binding }) => `${binding.name} is shared`),
    ];
};

const describeBinding = ({
    name,
    scope,
    isAsync,
    failsOnCall,
    callsSuppliers,
    edges,
}: NodeBinding): string => {
    const details = [
        scope,
        isAsync && 'async',
        failsOnCall > 0 && `fails on call ${failsOnCall}`,
        callsSuppliers && 'calls suppliers',
    ];
    const dependencies = edges.map(({ to, isDeferred, supplier }) =>
        [to, isDeferred && 'deferred', supplier && `supplier ${JSON.stringify(supplier)}`]
            .filter(part => part !== false && part !== null)
            .join(' ')
    );
    return `${name}: ${details.filter(Boolean).join(', ')} (${dependencies.join(', ')})`;
};

/**
 * Check containers of random graphs. A failure names the seed, and prints its graph. A promise that rejects with nothing
 * handling it is one too, since it ends a process that doesn't run tests.
 *
 * @param options - which graphs
 * @param options.seeds - how many, from seed 1
 * @param options.isSync - whether providers that could be async are sync instead
 * @param check - checks a graph's container
 * @returns how many graphs `container.check()` accepted, which are the ones checked
 * @rejects {Error} for the first graph `check` fails for
 */
export const forEachGraph = async (
    {
        seeds,
        isSync,
        ...options
    }: GraphOptions & { readonly isSync: boolean; readonly seeds: number },
    check: (graph: Graph, built: BuiltGraph) => Promise<void>
): Promise<number> => {
    let accepted = 0;
    for (let seed = 1; seed <= seeds; ++seed) {
        const graph = randomGraph(seed, options);
        const built = new BuiltGraph(graph, { isSync });
        if (!built.isAccepted()) {
            continue;
        }

        ++accepted;
        const describeFailure = (cause: unknown): Error => {
            const bindings = graph.flatMap(node => node.bindings);
            return new Error(
                [
                    `Seed ${seed}: ${(cause as Error).message}`,
                    ...bindings.map(binding => describeBinding(binding)),
                ].join('\n    '),
                { cause }
            );
        };
        // Uncaught, so it fails the test that is running. First, to name the seed before another listener throws.
        const onUnhandled = (reason: unknown): void => {
            throw describeFailure(reason);
        };
        process.prependListener('unhandledRejection', onUnhandled);
        try {
            await check(graph, built);
            // Node.js looks for unhandled rejections once per turn
            await setImmediate();
        } catch (err) {
            throw describeFailure(err);
        } finally {
            process.off('unhandledRejection', onUnhandled);
        }
    }
    return accepted;
};
