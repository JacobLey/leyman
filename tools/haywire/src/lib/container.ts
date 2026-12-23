import type {
    BindingListOutputType,
    BindingOutputType,
    GenericBinding,
    InstanceBinding,
} from '#binding';
import type {
    Caller,
    Creation,
    CreationFrame,
    DeferredRequest,
    Output,
    RequestChain,
    RequestPath,
    ScopeCache,
} from '#creation';
import type { SingletonInstance } from '#dispose';
import type {
    ClassToConstructable,
    GenericBaseHaywireId,
    GenericHaywireId,
    GenericOutputHaywireId,
    HaywireId,
    HaywireIdType,
    OutputHaywireId,
    RawType,
    StripAnnotations,
} from '#identifier';
import type { CombineListOutputs } from '#module';
import type { Scopes } from '#scopes';
import type {
    Extendable,
    InstanceOfClass,
    Invalid,
    InvalidInput,
    IsClass,
    NonExtendable,
} from '#types';
import { collectDependentIds, findLaxerIds, normalizeOutputId, TempBinding } from '#binding';
import {
    cacheCreation,
    createCreation,
    deferDependency,
    failCreation,
    isCalledByProvider,
    isCreated,
    rejectDeferred,
    relyOn,
    requestPathIds,
    resolveDeferred,
    reusableCreations,
    settled,
} from '#creation';
import { disposeSingletons } from '#dispose';
import {
    HaywireCircularDependencyError,
    HaywireContainerDisposedError,
    HaywireDisposerScopeError,
    HaywireDuplicateOutputError,
    HaywireError,
    HaywireInstanceOfResponseError,
    HaywireListResponseError,
    HaywireNotCreatedYetError,
    HaywireNullResponseError,
    HaywireProviderError,
    HaywireProviderMissingError,
    HaywireSyncSupplierError,
    HaywireUndefinedResponseError,
    validateAllSettled,
} from '#errors';
import { expandOutputId, expandSharedOutputIds, unsafeIdentifier } from '#identifier';
import {
    eagerRequestScope,
    eagerSingletonScope,
    isolatedRequestScope,
    requestScope,
    singletonScope,
    transientScope,
} from '#scopes';

/**
 * Where async providers are, on the way to everything a binding is created from (suppliers aside, which start later):
 * `'never'`, `'eager'` when only behind eager scopes, which are created first, or `'always'`.
 */
type AsyncReach = 'always' | 'eager' | 'never';

/**
 * A request for one or more bindings, which starts with a chain of its own.
 */
interface ContainerRequest {
    /**
     * Requested binding, or every binding of a list. A binding instead of an id since preloading creates some bindings of
     * a list and not others.
     */
    readonly bindings: GenericBinding | readonly GenericBinding[];
    readonly path: RequestPath;
    readonly requestCache: ScopeCache;
    /**
     * The same as `requestCache`, unless a supplier continues the request of its binding.
     */
    readonly supplierCache: ScopeCache;
    /**
     * Tracks what the whole request relies on, for a caller that waits for it.
     */
    readonly creation?: Creation;
    /**
     * Eager request bindings already being created earlier in this request.
     */
    readonly creatingEager?: ReadonlySet<GenericBinding>;
    /**
     * See {@link RequestChain.caller}.
     */
    readonly caller: Caller | null;
}

export type MaybeSyncContainer<
    Outputs extends [Extendable],
    Async extends boolean,
> = Async extends true ? Container<Outputs> : SyncContainer<Outputs>;

/**
 * A container with instance bindings added: each binding's output, a list's combined with the list's existing
 * outputs, as `bindInstance` combines them on a factory.
 *
 * @template Outputs - what the container provides before the bindings are added
 * @template Bindings - the instance bindings added
 * @template Async - `true` for a `Container`, `false` for a `SyncContainer`
 */
export type ExpandedContainer<
    Outputs extends [Extendable],
    Bindings extends GenericBinding,
    Async extends boolean,
> = MaybeSyncContainer<
    CombineListOutputs<
        BindingOutputType<Bindings['outputId']> | Outputs,
        BindingListOutputType<Bindings['outputId']>
    >,
    Async
>;

type NoBindingDeclared = [InvalidInput<'NoBindingDeclared'>];

/**
 * Output that a requested id or class must match in the container.
 *
 * @template IdOrClass - what the caller asked the container for
 */
type RequestedOutput<IdOrClass> = IdOrClass extends GenericHaywireId
    ? NonExtendable<
          RawType<IdOrClass>,
          IdOrClass['construct'],
          IdOrClass['annotations']['named'],
          IdOrClass['annotations']['list'] extends 'multi' | true ? true : false,
          IdOrClass['annotations']['nullable'],
          IdOrClass['annotations']['undefinable']
      >
    : IdOrClass extends IsClass
      ? // The id's class, which isn't `IdOrClass` when that is abstract or has a private constructor
        NonExtendable<
            InstanceOfClass<IdOrClass>,
            ClassToConstructable<IdOrClass>['construct'],
            null,
            false,
            false,
            false
        >
      : never;

/**
 * Validate that the container declares a binding for the requested id or class.
 *
 * @template Outputs - container outputs
 * @template IdOrClass - what the caller asked the container for
 */
type ValidateRequest<Outputs extends [Extendable], IdOrClass> = [
    RequestedOutput<IdOrClass>,
] extends Outputs
    ? []
    : NoBindingDeclared;

/**
 * Instance type returned for a requested id or class.
 *
 * @template IdOrClass - what the caller asked the container for
 */
type RequestedType<IdOrClass> = IdOrClass extends GenericHaywireId
    ? StripAnnotations<HaywireIdType<IdOrClass>, 'deferred' | 'supplier'>
    : IdOrClass extends IsClass
      ? InstanceOfClass<IdOrClass>
      : never;

declare const typeTracking: unique symbol;
/* eslint-disable unicorn/no-non-function-verb-prefix -- Keys of the methods they are named after */
const createContainerSym = Symbol('createContainer');
const preloadSyncSym = Symbol('preloadSync');
const getSyncSym = Symbol('getSync');
const addBoundInstancesSym = Symbol('addBoundInstances');
const getBoundIdSym = Symbol('getBoundId');
/* eslint-enable unicorn/no-non-function-verb-prefix */

/**
 * Whether an id resolves to a list: its `list` annotation is `true` or `'multi'`.
 *
 * @param id - output/dependency id
 * @returns whether the id resolves to a list
 */
const isListId = (id: GenericHaywireId): boolean => id.annotations.list !== false;

const isBindingList = (
    bindings: GenericBinding | readonly GenericBinding[]
): bindings is readonly GenericBinding[] => Array.isArray(bindings);

/**
 * Start a request's first chain.
 *
 * @param request - request to start
 * @returns place of the requested value's owner
 */
const requestFrame = (request: ContainerRequest): CreationFrame => ({
    creation: request.creation ?? createCreation(),
    caller: request.caller,
    baseId: null,
    path: request.path,
    owner: null,
    chain: {
        requestCache: request.requestCache,
        supplierCache: request.supplierCache,
        reusable: new Map(),
        deferred: null,
        caller: request.caller,
        deferredRequests: [],
    },
});

/**
 * Start the chain that creates a deferred dependency.
 *
 * @param deferredRequest - deferred dependency to create
 * @returns place of the dependency's owner
 */
const deferredFrame = (deferredRequest: DeferredRequest): CreationFrame => {
    const { path, chain } = deferredRequest.owner;
    return {
        path,
        creation: createCreation(),
        caller: chain.caller,
        baseId: null,
        owner: null,
        chain: {
            requestCache: chain.requestCache,
            supplierCache: chain.supplierCache,
            reusable: reusableCreations(deferredRequest),
            deferred: deferredRequest,
            caller: chain.caller,
            deferredRequests: [],
        },
    };
};

const bindingFrame = (
    binding: GenericBinding,
    path: RequestPath,
    owner: CreationFrame
): CreationFrame => {
    const creation = createCreation();
    return {
        path,
        owner,
        creation,
        caller: { binding, creation, parent: owner.caller },
        baseId: isListId(binding.outputId) ? null : binding.outputId.baseId(),
        chain: owner.chain,
    };
};

/**
 * Refuse to create a value again for a request that its own provider made, once that provider has failed.
 *
 * @param binding - binding to create
 * @param chain - chain that needs it
 * @throws {unknown} what the value failed with
 */
const assertCallerSucceeds = (binding: GenericBinding, chain: RequestChain): void => {
    for (let { caller } = chain; caller; caller = caller.parent) {
        if (caller.binding === binding && caller.creation.failure) {
            throw caller.creation.failure.error;
        }
    }
};

const listFrame = (
    bindings: readonly GenericBinding[],
    path: RequestPath,
    owner: CreationFrame
): CreationFrame => ({
    path,
    owner,
    creation: createCreation(),
    caller: owner.caller,
    // A list always has a binding, and they all share its id
    baseId: bindings[0]!.outputId.baseId(),
    chain: owner.chain,
});

/**
 * Complete a list from what its bindings returned.
 *
 * @param frame - whose creation gets the list as its output
 * @param elements - outputs of its bindings, in order, each an array of what one contributes
 * @returns output with everything they contribute, in one array
 */
const completeList = (frame: CreationFrame, elements: readonly Output[]): Output => {
    const output: Output = [elements.flatMap(([element]) => element as unknown[])];
    frame.creation.output = output;
    return output;
};

const validateOutputElement = (
    outputId: GenericOutputHaywireId,
    value: unknown,
    path: RequestPath
): void => {
    if (value === null) {
        if (!outputId.annotations.nullable) {
            throw new HaywireNullResponseError(outputId, requestPathIds(path));
        }
    } else if (value === undefined) {
        if (!outputId.annotations.undefinable) {
            throw new HaywireUndefinedResponseError(outputId, requestPathIds(path));
        }
    } else if (outputId.construct && !(value instanceof outputId.construct)) {
        throw new HaywireInstanceOfResponseError(outputId, value, requestPathIds(path));
    }
};

/**
 * Replace a binding in a set, keeping its position, so `describe()` and `toMermaid()` list a bound instance where
 * its placeholder was.
 *
 * @param bindings - set to update
 * @param existing - binding to replace
 * @param replacement - binding that takes its place
 */
const replaceInPlace = (
    bindings: Set<GenericBinding>,
    existing: GenericBinding,
    replacement: GenericBinding
): void => {
    const ordered = [...bindings];
    bindings.clear();
    for (const binding of ordered) {
        bindings.add(binding === existing ? replacement : binding);
    }
};

/**
 * Options for a container created from a module.
 */
export interface ContainerOptions {
    /**
     * Throw errors from providers as they are, rather than wrapped in a `HaywireProviderError` naming the request path.
     * Defaults to `false`. Unsafe, since a caught error no longer says which binding threw it, or the dependency chain
     * that requested it.
     */
    unsafeRawProviderErrors?: boolean;
}

/**
 * A binding in a {@link ContainerDescription}.
 */
export interface BindingDescription {
    /**
     * Id the binding provides.
     */
    readonly outputId: GenericHaywireId;
    readonly scope: Scopes;
    /**
     * Whether the provider is async.
     */
    readonly async: boolean;
    /**
     * Whether the id still has to be bound with `bindInstance()`. Only ever true in a container factory's description.
     * Such a binding has no provider, so its `scope` and `async` don't apply.
     */
    readonly unbound: boolean;
    /**
     * Dependencies in the order they are passed to the provider.
     */
    readonly dependencies: readonly {
        /**
         * Dependency as declared, including annotations like `.supplier()` and `.deferred()`.
         */
        readonly id: GenericHaywireId;
        /**
         * Output ids of the bindings that provide it (one for each element of a list). Empty when no binding does.
         */
        readonly providers: readonly GenericHaywireId[];
    }[];
}

/**
 * Every binding in a container, returned by `container.describe()`.
 */
export interface ContainerDescription {
    readonly bindings: readonly BindingDescription[];
}

/**
 * Escape text for a quoted Mermaid label, which would otherwise end at `"` and render `<...>` as HTML.
 *
 * @param text - label text
 * @returns text with special characters as Mermaid entity codes
 */
const escapeMermaid = (text: string): string =>
    // eslint-disable-next-line regexp/require-unicode-sets-regexp -- TypeScript rejects this `&` with the `v` flag (TS1508), though only `&&` is reserved
    text.replaceAll(/["#&<>]/gu, char => `#${char.codePointAt(0)!};`);

/**
 * Validate the value generated by a binding's provider against the declared output
 * (e.g. null but output is not nullable).
 *
 * List outputs are always an array (see `providerToMaybeList`), and each element is validated individually.
 *
 * Checked here rather than by each binding: every kind of binding gets the same check, and only the container knows
 * the request path the error reports.
 *
 * @param outputId - binding output id
 * @param value - value generated by provider
 * @param path - request path to the binding, reported if the value is invalid
 * @throws {HaywireListResponseError} when the value does not satisfy the output id
 */
const validateProviderOutput = (
    outputId: GenericOutputHaywireId,
    value: unknown,
    path: RequestPath
): void => {
    if (isListId(outputId)) {
        if (!Array.isArray(value)) {
            throw new HaywireListResponseError(outputId, value, requestPathIds(path));
        }
        for (const element of value) {
            validateOutputElement(outputId, element, path);
        }
    } else {
        validateOutputElement(outputId, value, path);
    }
};

/**
 * Container that will be wired to generate instances on demand.
 * Supports async providers externally, and sync providers internally
 * (either via suppliers or the extended {@link SyncContainer} class).
 *
 * Type declarations on the class are based on all the possible allowed inputs
 * (e.g. if based on a binding of Foo, there are entries for both Foo + Foo | null).
 *
 * This typing should be considered an internal implementation, and not hard-coded in
 * any way.
 *
 * Instances of containers are not created directly, and should be implemented via `createContainer`
 * which will use an underlying `Module` and perform the necessary checks to ensure that all
 * necessary bindings exist.
 *
 * Using a container comes in four steps.
 * 1) Checking
 *    - Optional step, although produces potentially unsafe code.
 *    - Should only be skipped if checks are performed elsewhere (e.g. during unit tests).
 * 2) Wiring
 *    - Sets up the actual data flow to generate instances based on scopes and suppliers.
 *    - Will perform checks, if not explicitly performed already
 * 3) Preload
 *    - Instantiates any eager singletons
 *    - Will perform wiring, if not explicitly performed already
 * 4) Get
 *    - Main use case of container. Used for actual instantiation, and can be used to continue to create more instances.
 *    - Will perform preload, if not explicitly performed already.
 *
 * @template Outputs
 */
export class Container<Outputs extends [Extendable]> {
    declare public [typeTracking]: Outputs;
    readonly #isSync: boolean;
    /**
     * Throw provider errors as they are, see {@link ContainerOptions}.
     */
    readonly #rawProviderErrors: boolean;
    /**
     * All bindings found in the original modules, merging both non-list and all list.
     */
    readonly #bindings: Set<GenericBinding>;
    /**
     * Binding mapped by the base id of the output
     */
    readonly #baseIdToBinding: Map<GenericBaseHaywireId, GenericBinding>;
    /**
     * List bindings mapped by shared based if of output
     */
    readonly #baseIdToListBindings: Map<GenericBaseHaywireId, readonly GenericBinding[]>;
    #checked: boolean;
    #wired: boolean;
    /**
     * Map of binding to all bindings in the possible request scope that are singletons.
     * Only set with singleton bindings.
     */
    readonly #singletonMap: Map<GenericBinding, readonly GenericBinding[]>;
    /**
     * Map of binding to all bindings that directly depend on it. Only populated for singletons.
     * Populated during wiring, so only for the bindings wired: an instance bound afterwards (see
     * `addBoundInstances`) is sync with no dependencies, so dependents needn't create it first, and it is never a
     * placeholder whose dependents need updating.
     *
     * Effectively inverse of `singletonMap`
     */
    readonly #upstreamDependents: Map<GenericBinding, Set<GenericBinding>>;
    /**
     * Map of binding, to all bindings that must first be "eagerly requested".
     * An entry exists for all bindings, but many will result in an empty array.
     *
     * Populated during the "wire" step.
     */
    readonly #requestMap: Map<GenericBinding, readonly GenericBinding[]>;
    /**
     * Map of binding, to whether creating it runs into an async provider. A "sync" binding that depends on an async one
     * isn't available synchronously either, unless the async one was created before, as eager scopes are.
     *
     * An entry exists for all bindings.
     * Populated during the "wire" step.
     */
    readonly #asyncReach: Map<GenericBinding, AsyncReach>;
    /**
     * Cache of singleton instances for the binding. Shared across every request,
     * and becomes populated over time.
     */
    readonly #singletonCache: ScopeCache = new Map();
    #preloaded: Promise<void> | null = null;
    /**
     * Every singleton instance this container has created, in creation order. An element of a list is one of its own.
     */
    readonly #singletonInstances: SingletonInstance[] = [];
    /**
     * Async requests in progress, which disposal waits for so their singletons are disposed too.
     */
    readonly #activeRequests = new Set<Promise<unknown>>();
    #disposed: Promise<void> | null = null;

    /**
     * Binding mapped by every possible valid id (same non-null binding will be present under both null and non-null ids).
     */
    readonly #idToBinding: Map<GenericOutputHaywireId, GenericBinding>;
    /**
     * List bindings mapped by every possible valid id.
     * The ids will be the intersection of all valid ids.
     */
    readonly #idToListBindings: Map<GenericOutputHaywireId, readonly GenericBinding[]>;

    /**
     * Create a container based on a map of bindings (coming from a module)
     * or from another container to be cloned.
     *
     * If input is map of bindings, populate datasets with binding data and defer to future user interaction for
     * checking/wiring/preloading.
     *
     * If input is exiting container, shallow copy all internal datasets _except_ singleton caches.
     * So if a wired container will remain wired after clone.
     * Note that in order to properly clone a SyncContainer, the SyncContainer constructor must be called first.
     *
     * @param params - Either a container to clone, or three values:
     *  1) map of id->binding or container
     *  2) map of base id to list bindings, providing multiple providers for list outputs
     *  3) container options
     */
    protected constructor(
        ...params:
            | readonly [Container<Outputs>]
            | readonly [
                  ReadonlyMap<GenericBaseHaywireId, GenericBinding>,
                  ReadonlyMap<GenericBaseHaywireId, readonly GenericBinding[]>,
                  ContainerOptions,
              ]
    ) {
        if (params.length === 1) {
            const [container] = params;
            this.#rawProviderErrors = container.#rawProviderErrors;
            this.#bindings = new Set(container.#bindings);
            this.#baseIdToBinding = new Map(container.#baseIdToBinding);
            this.#baseIdToListBindings = new Map(container.#baseIdToListBindings);

            this.#idToBinding = new Map(container.#idToBinding);
            this.#idToListBindings = new Map(container.#idToListBindings);

            this.#upstreamDependents = new Map(container.#upstreamDependents);

            this.#isSync = container.#isSync;
            this.#checked = container.#checked;
            this.#wired = container.#wired;

            this.#singletonMap = new Map(container.#singletonMap);
            this.#requestMap = new Map(container.#requestMap);
            this.#asyncReach = new Map(container.#asyncReach);
        } else {
            const [baseIdToBinding, baseIdToListBindings, options] = params;
            this.#rawProviderErrors = options.unsafeRawProviderErrors ?? false;
            this.#bindings = new Set(
                [...baseIdToBinding.values(), ...baseIdToListBindings.values()].flat()
            );
            this.#baseIdToBinding = new Map(baseIdToBinding);
            this.#baseIdToListBindings = new Map(baseIdToListBindings);

            this.#idToBinding = new Map(
                baseIdToBinding
                    .values()
                    .flatMap(binding =>
                        [...expandOutputId(binding.outputId)].map(id => [id, binding] as const)
                    )
            );
            this.#idToListBindings = new Map(
                [...baseIdToListBindings].flatMap(([baseId, listBindings]) =>
                    [
                        ...expandSharedOutputIds(
                            baseId,
                            listBindings.map(listBinding => listBinding.outputId)
                        ),
                    ].map(outputListId => [outputListId, listBindings])
                )
            );

            this.#upstreamDependents = new Map();

            this.#isSync = [...this.#bindings].every(binding => !binding.isAsync);
            this.#checked = false;
            this.#wired = false;

            this.#singletonMap = new Map();
            this.#requestMap = new Map();
            this.#asyncReach = new Map();
        }
    }

    /**
     * Exposed to module to create container in protected type-safe way.
     *
     * @param bindings - module bindings
     * @param listBindings - map of base id to list bindings
     * @param options - how the container handles provider errors
     * @returns type-safe async container
     */
    public static [createContainerSym]?<Outputs extends [Extendable]>(
        bindings: ReadonlyMap<GenericBaseHaywireId, GenericBinding>,
        listBindings: ReadonlyMap<GenericBaseHaywireId, readonly GenericBinding[]>,
        options: ContainerOptions
    ): Container<Outputs> {
        return new Container<Outputs>(bindings, listBindings, options);
    }

    /**
     * Attach a set of bindings to a factory-managed container.
     *
     * A container may have `TempBinding`s included, which are enough to pass checks + wires, but will fail to
     * actually instantiate the necessary instances.
     *
     * The factory will then collect these actual bindings later on, and pass them to the container.
     * The container is cloned internally first (to avoid accidental mutations of the original) then the `TempBinding`s
     * are replaced with `InstanceBindings` (guaranteed to be sync and have no other dependencies).
     *
     * Each `InstanceBinding` is internally spread over the possible outputIds, so callers should only provide a single
     * binding for each output.
     *
     * The existing wiring (_if_ already wired) is updated to point to these new bindings.
     *
     * @param container - Container (both sync or async) with temp bindings
     * @param bindings - list of instance bindings to
     * @returns cloned container with bindings attached
     * @throws {HaywireDuplicateOutputError} When incoming bindings overlap with existing declarations
     */
    public static [addBoundInstancesSym]?<
        Outputs extends [Extendable],
        Bindings extends InstanceBinding<GenericHaywireId>,
        Async extends boolean,
    >(
        container: MaybeSyncContainer<Outputs, Async>,
        bindings: readonly Bindings[]
    ): ExpandedContainer<Outputs, Bindings, Async> {
        // Same class as the container, which may be a `SyncContainer`
        const cloned = Reflect.construct(container.constructor as typeof Container, [
            container,
        ]) as ExpandedContainer<Outputs, Bindings, Async>;

        for (const binding of bindings) {
            if (isListId(binding.outputId)) {
                const existingListBinding = cloned.#baseIdToListBindings.get(
                    binding.outputId.baseId()
                )?.[0];
                if (existingListBinding) {
                    if (existingListBinding instanceof TempBinding) {
                        replaceInPlace(cloned.#bindings, existingListBinding, binding);

                        if (cloned.#wired) {
                            cloned.#singletonMap.delete(existingListBinding);
                            cloned.#requestMap.delete(existingListBinding);
                            cloned.#asyncReach.delete(existingListBinding);

                            const upstreamDependents =
                                cloned.#upstreamDependents.get(existingListBinding)!;
                            const replaceBinding = (
                                arr: readonly GenericBinding[]
                            ): GenericBinding[] =>
                                arr.map(bind => (bind === existingListBinding ? binding : bind));
                            for (const dependent of upstreamDependents) {
                                cloned.#singletonMap.set(
                                    dependent,
                                    replaceBinding(cloned.#singletonMap.get(dependent)!)
                                );
                            }
                        }

                        cloned.#upstreamDependents.delete(existingListBinding);
                    }

                    const existingListBindings = cloned.#baseIdToListBindings.get(
                        binding.outputId.baseId()
                    )!;
                    // A temp binding is a placeholder for a missing provider; it has already been
                    // pruned from `#bindings`/`#requestMap` above, so it must not linger in the
                    // resolved list (otherwise resolution dereferences a binding with no request map).
                    cloned.#baseIdToListBindings.set(binding.outputId.baseId(), [
                        ...existingListBindings.filter(
                            existing => !(existing instanceof TempBinding)
                        ),
                        binding,
                    ]);
                } else {
                    cloned.#baseIdToListBindings.set(binding.outputId.baseId(), [binding]);
                }
            } else {
                const existingBinding = cloned.#baseIdToBinding.get(binding.outputId.baseId());
                if (existingBinding) {
                    if (existingBinding instanceof TempBinding) {
                        replaceInPlace(cloned.#bindings, existingBinding, binding);

                        if (cloned.#wired) {
                            cloned.#singletonMap.delete(existingBinding);
                            cloned.#asyncReach.delete(existingBinding);

                            const upstreamDependents =
                                cloned.#upstreamDependents.get(existingBinding)!;
                            const replaceBinding = (
                                arr: readonly GenericBinding[]
                            ): GenericBinding[] =>
                                arr.map(bind => (bind === existingBinding ? binding : bind));
                            for (const dependent of upstreamDependents) {
                                cloned.#singletonMap.set(
                                    dependent,
                                    replaceBinding(cloned.#singletonMap.get(dependent)!)
                                );
                            }
                            cloned.#upstreamDependents.delete(existingBinding);
                        }
                    } else {
                        // Non-list cannot have overlapping implementations
                        throw new HaywireDuplicateOutputError([binding.outputId.baseId()]);
                    }
                }

                cloned.#baseIdToBinding.set(binding.outputId.baseId(), binding);
            }

            if (isListId(binding.outputId)) {
                // Map every valid output id variant to the full set of list bindings, mirroring
                // how the constructor builds `#idToListBindings`. Without this a freshly bound
                // list output would be absent from the map that `getAsync` consults.
                // Ids that are no longer satisfied by _every_ list binding (e.g. a nullable instance was appended)
                // must be removed, so a stricter request cannot receive laxer elements.
                const baseId = binding.outputId.baseId();
                const listBindings = cloned.#baseIdToListBindings.get(baseId)!;
                const outputListIds = expandSharedOutputIds(
                    baseId,
                    listBindings.map(listBinding => listBinding.outputId)
                );
                for (const staleListId of expandOutputId(baseId).difference(outputListIds)) {
                    cloned.#idToListBindings.delete(staleListId);
                }
                for (const outputListId of outputListIds) {
                    cloned.#idToListBindings.set(outputListId, listBindings);
                }
            } else {
                for (const outputId of expandOutputId(binding.outputId)) {
                    cloned.#idToBinding.set(outputId, binding);
                }
            }

            // Appends a binding that replaced no placeholder; one that did keeps its place
            cloned.#bindings.add(binding);

            if (!container.#wired) {
                continue;
            }

            cloned.#singletonMap.set(binding, []);
            cloned.#requestMap.set(binding, []);
            cloned.#asyncReach.set(binding, 'never');
        }

        return cloned;
    }

    /**
     * Pre-calculate paths for requests to take, so that the actual requests to the container can be determined immediately.
     * Does not actually perform any instantiations.
     *
     * Can safely be called multiple times, and will immediately short circuit successfully after the first.
     *
     * Calls check internally, to ensure container is in a healthy state before continuing.
     *
     * The wiring performed is:
     * Eager Singletons
     *   Eager singletons are tricky because despite their _potentially_ async nature, it is always safe to treat them as
     *     sync in other parts of requests. During the very beginning of initialization though, that is not necessarily safe,
     *     so calculate the dependency order in which singletons can be instantiated without causing issues.
     * Eager Requests
     *   Similar to singletons, eager requests can potentially be treated as sync. Again we need to ensure the values
     *     are constructed in the right order to safely access. Also ensures we _only_ eagerly instantiate providers
     *     relevant to this top-level request.
     * Determine which dependencies are safe for async
     *   Where possible, we want to use synchronous instantiation. The logic is overall simpler and more performant. However,
     *     it is not clear based on the binding alone whether or not an instantiation can be done synchronously (e.g. has async dependencies)
     *     so this is pre-calculated.
     */
    public wire(): void {
        if (this.#wired) {
            return;
        }

        this.check();

        for (const binding of this.#bindings) {
            this.#upstreamDependents.set(binding, new Set());
        }
        this.#wireSingletons();
        this.#wireRequests();
        this.#wireAsyncs();

        this.#wired = true;
    }

    /**
     * Check internals of container to protect against edge cases that cannot be protected against via traditional type safety.
     *
     * Can safely be called multiple times, and will immediately short circuit successfully after the first.
     *
     * The checks performed are:
     * Ensuring all dependencies have a binding
     *   Ideally module logic protect against this, but it is possible to accidentally re-instantiate an identifier, or to
     *     have classes that _should_ be treated separately, but actually are exact matches in TypeScript's duck typing.
     * Protect Circular dependencies
     *   Circular dependencies can be tricky to see directly, as they may be the result of large chains including suppliers.
     *     The type system does not attempt to protect against circulars for this reason, so a check must be performed to ensure
     *     either no circulars exist, or they are properly protected against with deferred dependencies and properly scoped suppliers.
     * Enforce circular suppliers
     *   The top level container will always be async if a single provider internally is async. However the suppliers generated internally
     *     _may_ be sync, if just that dependency path is all sync. The type system is not able to track this directly, because there are
     *     cases of async dependencies that can be treated as sync, because eager scoping will pre-cache the value.
     */
    public check(): void {
        if (this.#checked) {
            return;
        }
        this.#checkForDependenciesOutput();
        this.#checkForCircular();
        this.#checkForAsyncSupplier();
        this.#checkForDisposerScope();

        this.#checked = true;
    }

    /**
     * Describe every binding in the container and how they depend on each other. Meant for debugging and documentation,
     * see {@link toMermaid} for a diagram.
     *
     * Does not check the container, so a dependency with no binding is described (with no providers) rather than thrown.
     *
     * @returns every binding, in the order they were added to the module (list elements after the rest). In a container
     * factory's, an instance bound for an id the module depends on takes the place of its placeholder, and other bound
     * instances follow in the order they were bound.
     */
    public describe(): ContainerDescription {
        return {
            bindings: [...this.#bindings].map(binding => ({
                outputId: binding.outputId,
                scope: binding.scope,
                async: binding.isAsync,
                unbound: binding instanceof TempBinding,
                dependencies: binding.dependencyIds.map(id => ({
                    id,
                    providers: this.#dependencyProviders(id).map(provider => provider.outputId),
                })),
            })),
        };
    }

    /**
     * Render the dependency graph as a Mermaid flowchart, e.g. to paste in a Markdown file.
     *
     * Each binding is a node labeled with its output id and scope (and `async`), and a list's bindings with their position
     * in the list, since they share an id. An arrow points from a binding to each of
     * its dependencies, dotted for suppliers and deferred dependencies (which are not created before the binding).
     * A dependency with no binding is drawn with a dashed red border. In a container factory's graph, an id still to be
     * bound with `bindInstance()` is drawn with a dashed border.
     *
     * @returns Mermaid `flowchart` source
     */
    public toMermaid(): string {
        const bindings = [...this.#bindings];
        const nodeIds = new Map(bindings.map((binding, i) => [binding, `b${i}`]));
        const missingNodeIds = new Map<GenericOutputHaywireId, string>();
        const lines = ['flowchart LR'];
        let hasUnbound = false;

        for (const [binding, nodeId] of nodeIds) {
            const label = escapeMermaid(binding.outputId.toString());
            if (binding instanceof TempBinding) {
                // A factory's placeholder until an instance is bound, its scope is an implementation detail
                hasUnbound = true;
                lines.push(`    ${nodeId}["${label}<br/>bindInstance()"]:::unbound`);
                continue;
            }
            // The bindings of a list share its id, so each is numbered in list order to tell them apart
            const listBindings = isListId(binding.outputId)
                ? this.#bindingsOf(binding.outputId)
                : [];
            const details = [
                listBindings.length > 1 &&
                    `binding ${listBindings.indexOf(binding) + 1} of ${listBindings.length}`,
                binding.scope.description,
                binding.isAsync && 'async',
            ]
                .filter(Boolean)
                .join(', ');
            lines.push(`    ${nodeId}["${label}<br/>${details}"]`);
        }
        for (const [binding, nodeId] of nodeIds) {
            for (const dependencyId of binding.dependencyIds) {
                const { deferred, supplier } = dependencyId.annotations;
                let arrow = '-->';
                if (typeof supplier === 'object') {
                    arrow = `-. ${supplier.sync ? 'supplier' : 'async supplier'} .->`;
                } else if (deferred) {
                    arrow = '-. deferred .->';
                }

                const providers = this.#dependencyProviders(dependencyId);
                if (providers.length === 0) {
                    const missingId = normalizeOutputId(dependencyId) as GenericOutputHaywireId;
                    let missingNodeId = missingNodeIds.get(missingId);
                    if (missingNodeId === undefined) {
                        missingNodeId = `m${missingNodeIds.size}`;
                        missingNodeIds.set(missingId, missingNodeId);
                        lines.push(
                            `    ${missingNodeId}["${escapeMermaid(missingId.toString())}<br/>missing"]:::missing`
                        );
                    }
                    lines.push(`    ${nodeId} ${arrow} ${missingNodeId}`);
                }
                for (const provider of providers) {
                    lines.push(`    ${nodeId} ${arrow} ${nodeIds.get(provider)!}`);
                }
            }
        }
        if (hasUnbound) {
            lines.push('    classDef unbound stroke-dasharray:4');
        }
        if (missingNodeIds.size > 0) {
            lines.push('    classDef missing stroke:#d33,stroke-dasharray:4');
        }

        return lines.join('\n');
    }

    /**
     * Pre-calculate all eager singletons.
     *
     * Conceptually it is safe to run multiple times, due to scope caching. Attempts to improve performance
     * by just returning a promise that resolves with a previous `preload`'s success.
     *
     * All singletons are attempted to be invoked in parallel. However the invocation of singleton dependencies
     * is called prior to a single instance, as pre-calculated in `#wireSingletons`, and caching will kick in
     * for following requests.
     *
     * If this is an all sync-container, fall back on the sync version of this method to ensure all instances are
     * cached before the method returns.
     *
     * Ensures that container is wired before any loading.
     *
     * @returns promise that resolves once all the preloads are complete
     */
    public async preloadAsync(): Promise<void> {
        this.#assertNotDisposed();
        // Similar to implementation methods, it is important that no `await` occurs until
        // `#preloaded` has been written to, to ensure no race conditions between multiple `preload` calls.
        if (this.#preloaded) {
            await this.#preloaded;
            return;
        }

        if (this.#isSync) {
            this.#preload();
            return;
        }
        this.wire();

        // eslint-disable-next-line unicorn/prefer-promise-try -- Starts after `#preloaded` is assigned, so a failure can reset it
        this.#preloaded = Promise.resolve()
            // eslint-disable-next-line unicorn/prefer-await -- Part of the chain, which starts after `#preloaded` is assigned
            .then(async () => {
                const reqScope: ScopeCache = new Map();
                const requestSingletons = async (
                    bindings: Iterable<GenericBinding>
                ): Promise<void> => {
                    const requests = Array.from(bindings, async binding => {
                        await requestSingletons(this.#singletonMap.get(binding)!);
                        await this.#getMaybeSync({
                            bindings: binding,
                            path: { id: binding.outputId, parent: null },
                            caller: null,
                            requestCache: reqScope,
                            supplierCache: reqScope,
                        });
                    });
                    try {
                        await Promise.all(requests);
                    } finally {
                        // One failure doesn't stop the others, so wait for them. Disposing a container that failed to
                        // preload waits for this promise, and has to know every singleton that was created.
                        await Promise.allSettled(requests);
                    }
                };
                await requestSingletons(this.#singletonMap.keys());
            })
            // eslint-disable-next-line unicorn/prefer-await -- Part of the chain, which starts after `#preloaded` is assigned
            .catch(async (err: unknown) => {
                this.#preloaded = null;
                throw err;
            });

        await this.#preloaded;
    }

    /**
     * Request an instance from the container.
     *
     * Type-checking enforces that the requested value is actually defined in this container, and translates the requested
     * identifier to instance type.
     *
     * Will attempt to preload any eager singletons, if not already done.
     *
     * @param id - {@link HaywireId} to instantiate
     */
    public getAsync<IdOrClass extends GenericHaywireId | IsClass>(
        idOrClass: IdOrClass & Invalid<ValidateRequest<Outputs, IdOrClass>>
    ): Promise<RequestedType<IdOrClass>>;
    public async getAsync<Id extends GenericHaywireId>(
        idOrClass: Id
    ): Promise<StripAnnotations<HaywireIdType<Id>, 'deferred' | 'supplier'>> {
        const id = this.#getBoundId(idOrClass);
        await this.preloadAsync();
        const requestCache: ScopeCache = new Map();
        return this.#getMaybeSyncId(id, requestCache, requestCache) as Promise<
            StripAnnotations<HaywireIdType<Id>, 'deferred' | 'supplier'>
        >;
    }

    /**
     * Release every singleton instance this container created. Each is disposed before every singleton its binding
     * depends on, directly or through other bindings, suppliers and deferred dependencies. In a cycle, the one created
     * last goes first.
     *
     * Instances are disposed with their binding's disposer, by default `Symbol.asyncDispose` or `Symbol.dispose`
     * when the instance implements them. Instances bound with `withInstance()` or `bindInstance()` are not disposed.
     * An instance that several bindings return is disposed by default once, unless one of them declares a disposer.
     *
     * Once called, the container rejects any further requests (including from suppliers).
     * Requests already in progress are completed first, so their singletons are disposed too.
     *
     * Safe to call multiple times. Instances are only disposed once.
     *
     * @returns promise that resolves once every instance is disposed
     * @throws {unknown} if any disposer fails, after attempting the rest (`HaywireMultiError` if several fail)
     */
    public async disposeAsync(): Promise<void> {
        this.#disposed ??= this.#dispose();
        return this.#disposed;
    }

    /**
     * Alias of {@link disposeAsync}, so containers work with `await using`.
     *
     * @returns promise that resolves once every instance is disposed
     */
    public async [Symbol.asyncDispose](): Promise<void> {
        return this.disposeAsync();
    }

    /**
     * Bindings that provide an id: each binding of a list, or its one binding.
     *
     * @param id - output or dependency id, which the container has been checked to provide
     * @returns its bindings
     */
    #bindingsOf(id: GenericHaywireId): readonly GenericBinding[] {
        const baseId = id.baseId();
        return isListId(baseId)
            ? this.#baseIdToListBindings.get(baseId)!
            : [this.#baseIdToBinding.get(baseId)!];
    }

    /**
     * What to request for an id: the bindings of a list, which resolve to an array, or its one binding.
     *
     * @param id - output or dependency id, which the container has been checked to provide
     * @returns its binding, or a list's bindings
     */
    #requestOf(id: GenericHaywireId): GenericBinding | readonly GenericBinding[] {
        const baseId = id.baseId();
        return isListId(baseId)
            ? this.#baseIdToListBindings.get(baseId)!
            : this.#baseIdToBinding.get(baseId)!;
    }

    /**
     * Wrap an error thrown by a provider with the request path, unless Haywire threw it
     * (e.g. a supplier the provider called) or the container keeps raw provider errors.
     *
     * @param binding - binding whose provider threw
     * @param err - thrown value
     * @param path - request path to the binding
     * @returns error to throw
     */
    #providerError(binding: GenericBinding, err: unknown, path: RequestPath): unknown {
        return this.#rawProviderErrors || err instanceof HaywireError
            ? err
            : new HaywireProviderError(binding.outputId, err, requestPathIds(path));
    }

    /**
     * Bindings that would provide a dependency, matched the same way {@link check} does.
     *
     * @param dependencyId - dependency as declared on a binding
     * @returns every list element for a list dependency, otherwise the single binding. Empty when no binding matches.
     */
    #dependencyProviders(dependencyId: GenericHaywireId): readonly GenericBinding[] {
        const outputId = normalizeOutputId(dependencyId) as GenericOutputHaywireId;
        if (isListId(outputId)) {
            return this.#idToListBindings.get(outputId) ?? [];
        }
        const binding = this.#idToBinding.get(outputId);
        return binding ? [binding] : [];
    }

    /**
     * Check that every dependency declared in bindings has an equivalent binding declared.
     *
     * For the most part, we are protected against this by strongly-typed modules and container creation, but there are ways to
     * accidentally get around this.
     *
     * The two main ways that type safety may fail (so this check still needs to exist):
     * Accidentally redefining the same identifier.
     *   The issue arises from `identifier() !== identifier()`.
     *     So even if the exact same types/names are provided, the actual values seen by JavaScript are different.
     *   note classes are generally protected from this (`identifier(Foo) === identifier(Foo)`) but can still result in other errors (see second point).
     * Using class constructors for instances that are exact matches via duck-typing.
     *   According to TypeScript, classes that have the exact same interface are replaceable with eachother.
     *     Often times this is actually desired behavior, but can result in unexpected behavior.
     *     ```
     *     class Foo {
     *         similarValue: 123;
     *     }
     *     class Bar {
     *         similarValue: 123;
     *     }
     *     // Legal!
     *     const x: Foo = new Bar();
     *     ```
     *     As a result, haywire cannot tell the difference between `identifier(Foo)` and `identifier(Bar)`.
     *
     * @throws {HaywireProviderMissingError} when a binding declares a dependency that is not found within the container
     */
    #checkForDependenciesOutput(): void {
        const dependentIds = collectDependentIds(this.#bindings);

        const missingIds = dependentIds
            .keys()
            .filter(id => !this.#isBound(id))
            .toArray();
        if (missingIds.length > 0) {
            throw this.#providerMissingError(missingIds, dependentIds);
        }
    }

    /**
     * Containers only keep singleton instances, so only those can be disposed.
     * A disposer declared on any other binding would never run.
     *
     * @throws {HaywireDisposerScopeError} when a non-singleton binding declares a disposer
     */
    #checkForDisposerScope(): void {
        const invalidIds = [...this.#bindings]
            .filter(
                binding =>
                    (binding.disposer ?? null) !== null &&
                    binding.scope !== singletonScope &&
                    binding.scope !== eagerSingletonScope
            )
            .map(binding => binding.outputId);

        if (invalidIds.length > 0) {
            throw new HaywireDisposerScopeError(invalidIds);
        }
    }

    async #dispose(): Promise<void> {
        await Promise.allSettled([this.#preloaded, ...this.#activeRequests]);

        const singletons = this.#singletonInstances.splice(0);
        this.#singletonCache.clear();
        await disposeSingletons(singletons, binding =>
            binding.dependencyIds.flatMap(id => this.#bindingsOf(id))
        );
    }

    #assertNotDisposed(): void {
        if (this.#disposed) {
            throw new HaywireContainerDisposedError();
        }
    }

    /**
     * Flag any instances of "illegal" circular dependencies, and throw an error.
     *
     * Circular bindings are defined as cases where in order to create dependency `A`,
     * Haywire must first provide it with an instance of `A` (either directly, or via the chain of sub-dependencies)
     *
     * This is naively impossible, and results in infinite requests for `A`, even if using a scope that
     * can take advantage of caching (because the original request can never return to populate the cache).
     *
     * The best solution is to simply avoid circular dependencies in design.
     *
     * The next best is to utilize "deferred" dependencies. This means the dependency is on a promise that _eventually_ resolves to
     * the requested value.
     *
     * For non-supplier dependencies, a deferred dependency successfully "breaks the chain".
     *
     * e.g. `A` depends on `B` depends on `C` depends on `D`, which _circularly_ depends on `A`.
     * Making any single of these dependencies deferred is enough.
     *
     * For supplier dependencies, this may not be enough.
     *
     * e.g. `A` depends on `B`. `B` depends on deferred `C`. `C` depends on a supplier of `D`. `D` depends on `A`.
     *
     * In order to supply the instance of `C` to `B`, we need to create a supplier of `D`. This _supplier_ can _theoretically_ be used
     * immediately in the provider, which instantiates a _new_ request for `D` (which requests `A`, and `B`!).
     *
     * This is the infinite loop we were trying to avoid.
     *
     * Suppliers are only allowed in a circular dependency when a binding in the chain has a scope that can re-use a previously cached value.
     * That means either a singleton scope, or request scope with propagation.
     *
     * In the example above, if the supplier propagated scope and `B` had been `request scope`d, it would be valid.
     * This is because newly "supplied" instances of D could fall back on cached version of B instead of re-instanting and infinitely looping.
     *
     * In order to detect these circular dependencies, perform a check for each individual binding.
     * Iterate over each dependency, tracking the current "chain".
     *
     * If we end at a binding with no dependencies, that "chain" is safe.
     * If we end up at a dependency that is _already_ in the chain, end this check (if it is illegally circular, let that binding perform its own check).
     * If we end up at a dependency of our original binding:
     *     If we never crossed a deferred boundary, flag this as circular
     *     Else
     *          If there is a singleton-scoped in the chain, it is safe
     *          If there is a request-scoped in the chain
     *              If never crossed a non-propagating supplier boundary, it is safe
     *              else flag this is as circular
     *
     * We can optimize the _safe_ paths a bit.
     * If we know `A` is not flagged as a circular, then any time `A` comes up in the check, we can immediately declare the chain safe.
     * However we cannot do the same for _unsafe_ paths (which matters less, since performance in the case that eventually throws an error is less important).
     *
     * example: `A` depends on `B`, `B` depends on `C`, and `C` depends on `B`.
     * Both `B` and `C` are unsafe circulars. However this is not `A`'s fault, and should be excluded from the reporting.
     *
     * @throws {HaywireCircularDependencyError} when dependencies found to be circularly dependent on themselves. The chains provided are unique.
     */
    #checkForCircular(): void {
        const safeOutputs = new Set<GenericBaseHaywireId>();
        const circularPaths: GenericHaywireId[][] = [];
        const singletonScopes = new Set([eagerSingletonScope, singletonScope]);
        const requestScopes = new Set([eagerRequestScope, requestScope]);

        interface ChainLink {
            // Binding for dependency.
            // In case of lists, each binding is its own link that is evaluated as a separate chain
            binding: GenericBinding;
            // The dependency this binding declares to reach the next link in the chain.
            // A binding with multiple dependencies will result in multiple branching chains.
            outgoing: GenericHaywireId;
        }
        const isChainSafe = (chain: ChainLink[]): boolean => {
            if (chain.some(({ outgoing }) => outgoing.annotations.deferred)) {
                // Only if there is deferred can circular dependencies be acceptable

                if (chain.some(({ binding }) => singletonScopes.has(binding.scope))) {
                    // Singletons will eventually run into cached value, so are safe (regardless of suppliers).
                    // A supplier called while the cached value's deferred dependencies are created gets it as soon as
                    // its provider returns (see `#getImplementation`), so an async container doesn't wait on itself.
                    return true;
                }

                if (chain.some(({ binding }) => requestScopes.has(binding.scope))) {
                    // Request scopes are safe _only_ if the scope is propagated the entire way.
                    return chain.every(({ binding, outgoing }) => {
                        const { supplier } = outgoing.annotations;
                        if (typeof supplier === 'object') {
                            return (
                                supplier.propagateScope && binding.scope !== isolatedRequestScope
                            );
                        }
                        return true;
                    });
                }

                // If there are no suppliers, this is safe
                return chain.every(({ outgoing }) => outgoing.annotations.supplier === false);
            }
            return false;
        };

        // How many cycles the walk has reached so far. An output safe with none below it stays safe on any other route,
        // since reaching a cycle from there would mean reaching one from here. One with a cycle below it isn't recorded,
        // since whether a cycle is safe depends on the chain that closes it.
        let cyclesReached = 0;

        const isOutputSafe = (
            dependencyId: GenericHaywireId,
            evaluatedOutputIds: Set<GenericBaseHaywireId>,
            dependencyChain: ChainLink[]
        ): boolean => {
            const baseId = dependencyId.baseId();
            if (safeOutputs.has(baseId)) {
                return true;
            }

            const bindings = this.#bindingsOf(baseId);

            if (evaluatedOutputIds.has(baseId)) {
                ++cyclesReached;
                // Each link pairs a binding with the edge it declares outward, so the cycle
                // sub-chain is already aligned: its first link is the binding that produces
                // `baseId`, and its last link's `outgoing` is the current `dependencyId` that
                // closes the loop. No re-alignment needed.
                let isFoundCircular = false;
                const circularChain = [...dependencyChain].filter(link => {
                    if (link.binding.outputId.baseId() === baseId) {
                        isFoundCircular = true;
                    }
                    return isFoundCircular;
                });
                if (isChainSafe(circularChain)) {
                    return true;
                }
                circularPaths.push(circularChain.map(link => link.outgoing));
                return false;
            }

            const cyclesBefore = cyclesReached;
            const isEveryBindingSafe = bindings.every(binding => {
                const evaluatedOutputIdsForBinding = new Set(evaluatedOutputIds);
                evaluatedOutputIdsForBinding.add(baseId);
                let isSafe = true;
                for (const nextDependencyId of binding.dependencyIds) {
                    const dependencyChainForBinding = [
                        ...dependencyChain,
                        { binding, outgoing: nextDependencyId },
                    ];
                    // Evaluate the recursion first (never short-circuit) so that every
                    // dependency is explored and all circular paths are collected, not just
                    // the first unsafe one.
                    isSafe =
                        isOutputSafe(
                            nextDependencyId,
                            evaluatedOutputIdsForBinding,
                            dependencyChainForBinding
                        ) && isSafe;
                }
                return isSafe;
            });
            if (isEveryBindingSafe && cyclesReached === cyclesBefore) {
                safeOutputs.add(baseId);
            }
            return isEveryBindingSafe;
        };

        for (const binding of this.#bindings) {
            const baseId = binding.outputId.baseId();
            if (isOutputSafe(baseId, new Set(), [])) {
                safeOutputs.add(baseId);
            }
        }

        if (circularPaths.length > 0) {
            throw new HaywireCircularDependencyError(circularPaths);
        }
    }

    /**
     * Suppliers are by default synchronous, even if the underlying container is async
     * (although they can be flagged async to avoid this issue altogether).
     *
     * A supplier can be sync when the binding is synchronous and every dependency qualifies as synchronous.
     * It can also be synchronous if async binding or dependencies can utilize eager scopes.
     *
     * Note that deferred does not "protect" a binding from async dependencies.
     * This is because deferred dependencies will resolve by the time the request completes
     * (or rather, immediately on the next event loop, which is the best we can do with promises).
     * So a deferred dependency must resolve synchronously as well.
     *
     * Suppliers that propagate their scope (and are not supplier-scoped themselves) can benefit from eager request bindings,
     * but ones that do not can only rely on eager singletons.
     *
     * We only need to inspect sync suppliers
     * (async suppliers don't have this problem, and regular bindings can obfuscate the instantiation logic, the whole point of DI)
     * to see if the dependency chain is safe.
     *
     * Some optimizations can be performed to prevent duplicate checks against suppliers.
     * e.g. both Foo + Bar has dependency on supplier of Baz can re-use the same calculation.
     *
     * @throws {HaywireSyncSupplierError} When a synchronous supplier is declared for a provider that must be async
     */
    #checkForAsyncSupplier(): void {
        /**
         * Find whether a binding can be supplied synchronously.
         *
         * @param binding - binding a supplier would request
         * @param chain - base ids on the way to this binding, a cycle stops at
         * @param visited - bindings already walked from this supplier's binding. Nothing async was found from them,
         * and a second route can't find more: whatever `chain` hid then, it still hides or has since been walked.
         * Keyed by binding since list elements share a base id, so one being walked doesn't mean its siblings have been.
         * @param eagerScopes - scopes created before the supplier is called
         * @returns `null` when the binding is safe to supply synchronously. Otherwise the chain of output ids
         * from the binding to the first async binding found, to explain the failure.
         */
        const findAsyncChain = (
            binding: GenericBinding,
            chain: Set<GenericOutputHaywireId>,
            visited: Set<GenericBinding>,
            eagerScopes: Set<Scopes>
        ): GenericOutputHaywireId[] | null => {
            const baseId = binding.outputId.baseId();
            if (
                // Part of circular dependency.
                // If we are sync up until this point, it can remain sync.
                chain.has(baseId) ||
                visited.has(binding) ||
                // If the "parent" scopes have already eagerly created these resources,
                // will be synchronously available
                eagerScopes.has(binding.scope)
            ) {
                return null;
            }
            if (binding.isAsync) {
                // Value cannot guaranteed to be present, even if belonging to "parent" scope.
                return [binding.outputId];
            }
            visited.add(binding);
            chain.add(baseId);
            for (const dependencyId of binding.dependencyIds) {
                const { supplier } = dependencyId.annotations;
                if (typeof supplier === 'object' && (!supplier.propagateScope || !supplier.sync)) {
                    // Either async boundary or separate request.
                    // Separate requests are validated in separate iteration
                    continue;
                }
                const dependencyBaseId = dependencyId.baseId();
                const dependencyBindings = this.#bindingsOf(dependencyBaseId);
                // Continue checking dependencies
                for (const dependencyBinding of dependencyBindings) {
                    const asyncChain = findAsyncChain(
                        dependencyBinding,
                        chain,
                        visited,
                        eagerScopes
                    );
                    if (asyncChain) {
                        return [binding.outputId, ...asyncChain];
                    }
                }
            }
            chain.delete(baseId);
            return null;
        };

        // Only a supplier that propagates the request scope of its binding (one not isolated in a request of its own)
        // continues the parent request, whose eager request bindings are already created. Every other supplier is the
        // "entrypoint" of a new request, so can only rely on eager singletons.
        const continuedRequest = {
            eagerScopes: new Set<Scopes>([eagerRequestScope, eagerSingletonScope]),
            asyncChains: new Map<GenericBinding, GenericOutputHaywireId[] | null>(),
        };
        const newRequest = {
            eagerScopes: new Set<Scopes>([eagerSingletonScope]),
            asyncChains: new Map<GenericBinding, GenericOutputHaywireId[] | null>(),
        };

        const unsafeSupplierBindings: HaywireSyncSupplierError['unsafeSupplierBindings'] = [];
        for (const dependentBinding of this.#bindings) {
            for (const supplierId of dependentBinding.dependencyIds) {
                const { supplier } = supplierId.annotations;
                if (typeof supplier !== 'object' || !supplier.sync) {
                    continue;
                }
                const request =
                    supplier.propagateScope && dependentBinding.scope !== isolatedRequestScope
                        ? continuedRequest
                        : newRequest;
                // A list supplier requests every element
                for (const suppliedBinding of [this.#requestOf(supplierId)].flat()) {
                    let asyncChain = request.asyncChains.get(suppliedBinding);
                    if (asyncChain === undefined) {
                        asyncChain = findAsyncChain(
                            suppliedBinding,
                            new Set(),
                            new Set(),
                            request.eagerScopes
                        );
                        request.asyncChains.set(suppliedBinding, asyncChain);
                    }
                    if (asyncChain) {
                        unsafeSupplierBindings.push({
                            bindingOutputId: suppliedBinding.outputId,
                            dependentOutputId: dependentBinding.outputId,
                            supplierId,
                            asyncChain,
                        });
                    }
                }
            }
        }

        if (unsafeSupplierBindings.length > 0) {
            throw new HaywireSyncSupplierError(unsafeSupplierBindings);
        }
    }

    /**
     * Precalcuate list of eager singletons that need to be instantiated, before
     * the specified eager singleton can be instantiated.
     *
     * Only populates entries for eager singletons, so possible resulting map is actually empty or
     * has no dependencies declared.
     *
     * Does not actually perform the instantiations.
     */
    #wireSingletons(): void {
        // Walks only the edges `check()` rejects cycles through (it runs before wiring), so needs no cycle guard
        const collectBindings = (
            binding: GenericBinding,
            visited: Set<GenericBinding>,
            collected: Set<GenericBinding>
        ): void => {
            for (const dependencyId of binding.dependencyIds) {
                const { deferred, supplier } = dependencyId.annotations;
                if (deferred || (typeof supplier === 'object' && !supplier.sync)) {
                    continue;
                }
                for (const dependencyBinding of this.#bindingsOf(dependencyId)) {
                    if (dependencyBinding.scope === eagerSingletonScope) {
                        collected.add(dependencyBinding);
                    } else if (!visited.has(dependencyBinding)) {
                        visited.add(dependencyBinding);
                        collectBindings(dependencyBinding, visited, collected);
                    }
                }
            }
        };

        for (const binding of this.#bindings) {
            if (binding.scope !== eagerSingletonScope) {
                continue;
            }
            const collected = new Set<GenericBinding>();
            collectBindings(binding, new Set(), collected);
            const singletonBindings = [...collected];
            this.#singletonMap.set(binding, singletonBindings);
            for (const singletonBinding of singletonBindings) {
                this.#upstreamDependents.get(singletonBinding)!.add(binding);
            }
        }
    }

    /**
     * Map of binding being requested, to bindings that need to be optimisitcally instantiated first.
     *
     * Applies to both top-level requests, and suppliers that do not propagate scope.
     * (Suppliers that do propagate scope don't need to re-instantiate anything)
     *
     * Will contain entries for every request. This ensures that no extra values are instantiated during
     * a request that are not related to the dependency graph.
     *
     * Does not actually perform the instantiations.
     */
    #wireRequests(): void {
        // `stack` holds the base ids being walked, so a cycle (or a list element reaching its own list) stops there.
        // `visited` holds the bindings walked from this root, so each is walked once however many routes reach it.
        // A second route can't collect more: whatever `stack` hid then, it still hides or has since been walked.
        // Keyed by binding since list elements share a base id, so one being walked doesn't mean its siblings have been.
        const collectBindings = (
            binding: GenericBinding,
            stack: Set<GenericBaseHaywireId>,
            visited: Set<GenericBinding>,
            collected: Set<GenericBinding>
        ): void => {
            const baseId = binding.outputId.baseId();
            if (stack.has(baseId) || visited.has(binding)) {
                return;
            }
            visited.add(binding);
            stack.add(baseId);
            for (const dependencyId of binding.dependencyIds) {
                const { supplier } = dependencyId.annotations;
                if (typeof supplier === 'object' && !supplier.propagateScope) {
                    // Starts a new request, which creates its own eager request values
                    continue;
                }
                for (const dependencyBinding of this.#bindingsOf(dependencyId)) {
                    if (dependencyBinding.scope === eagerSingletonScope) {
                        continue;
                    }
                    if (dependencyBinding.scope === eagerRequestScope) {
                        collected.add(dependencyBinding);
                    } else {
                        collectBindings(dependencyBinding, stack, visited, collected);
                    }
                }
            }
            stack.delete(baseId);
        };
        for (const binding of this.#bindings) {
            const eagerBindings = new Set<GenericBinding>();
            collectBindings(binding, new Set(), new Set(), eagerBindings);
            this.#requestMap.set(binding, [...eagerBindings]);
        }
    }

    /**
     * Find which bindings can be created synchronously, see {@link #asyncReach}.
     *
     * Suppliers don't count, since the binding is given a function. Deferred dependencies do: they are created by the end
     * of the same request.
     */
    #wireAsyncs(): void {
        const eagerScopes = new Set<Scopes>([eagerRequestScope, eagerSingletonScope]);
        const dependents = new Map<GenericBinding, GenericBinding[]>(
            [...this.#bindings].map(binding => [binding, []])
        );
        for (const binding of this.#bindings) {
            for (const dependencyId of binding.dependencyIds) {
                if (typeof dependencyId.annotations.supplier === 'object') {
                    continue;
                }
                for (const dependencyBinding of this.#bindingsOf(dependencyId)) {
                    dependents.get(dependencyBinding)!.push(binding);
                }
            }
        }

        const collectDependents = (
            isFollowed: (binding: GenericBinding) => boolean
        ): Set<GenericBinding> => {
            const reached = new Set<GenericBinding>();
            const pending = [...this.#bindings].filter(binding => binding.isAsync);
            for (let binding = pending.pop(); binding; binding = pending.pop()) {
                if (reached.has(binding)) {
                    continue;
                }

                reached.add(binding);
                if (isFollowed(binding)) {
                    pending.push(...dependents.get(binding)!);
                }
            }
            return reached;
        };
        const reachesAsync = collectDependents(() => true);
        const alwaysAsync = collectDependents(binding => !eagerScopes.has(binding.scope));

        for (const binding of this.#bindings) {
            const reach = reachesAsync.has(binding) ? 'eager' : 'never';
            this.#asyncReach.set(binding, alwaysAsync.has(binding) ? 'always' : reach);
        }
    }

    /**
     * Cache that keeps a binding's value, by its scope.
     *
     * @param binding - binding to look up
     * @param caches - caches of the current request
     * @returns cache, `null` for a transient binding
     */
    #cacheOf(
        binding: GenericBinding,
        caches: Pick<RequestChain, 'requestCache' | 'supplierCache'>
    ): ScopeCache | null {
        return {
            [transientScope]: null,
            [eagerSingletonScope]: this.#singletonCache,
            [singletonScope]: this.#singletonCache,
            [eagerRequestScope]: caches.requestCache,
            [requestScope]: caches.requestCache,
            [isolatedRequestScope]: caches.supplierCache,
        }[binding.scope];
    }

    /**
     * Whether a binding can be created synchronously at this point of a request.
     *
     * Depends on more than the bindings: an eager value is only available once created, which it isn't yet while eager
     * values are created themselves, or in a request of a supplier that doesn't create them.
     *
     * @param binding - binding to create
     * @param caches - caches of the current request
     * @param visited - bindings already checked, which a cycle stops at
     * @returns whether every async value it takes has been created
     */
    #isSyncNow(
        binding: GenericBinding,
        caches: Pick<RequestChain, 'requestCache' | 'supplierCache'>,
        visited = new Set<GenericBinding>()
    ): boolean {
        const reach = this.#asyncReach.get(binding)!;
        if (reach === 'never' || visited.has(binding)) {
            return true;
        }
        visited.add(binding);
        const cached = this.#cacheOf(binding, caches)?.get(binding);
        if (cached) {
            return isCreated(cached);
        }
        return (
            reach === 'eager' &&
            binding.dependencyIds.every(
                dependencyId =>
                    typeof dependencyId.annotations.supplier === 'object' ||
                    this.#bindingsOf(dependencyId).every(dependencyBinding =>
                        this.#isSyncNow(dependencyBinding, caches, visited)
                    )
            )
        );
    }

    /**
     * Create what an id asks for: the value of its one binding, or the array made by every binding of a list.
     *
     * A list's bindings are each routed on their own, so the sync ones of a list with an async one are still created by
     * the sync path. Their values are kept in binding order, whichever provider returns first.
     *
     * @param bindings - binding, or a list's bindings
     * @param path - request path to the id
     * @param owner - place of the value it is created for
     * @returns created value
     */
    #create(
        bindings: GenericBinding | readonly GenericBinding[],
        path: RequestPath,
        owner: CreationFrame
    ): Output | Promise<Output> {
        if (!isBindingList(bindings)) {
            return this.#isSyncNow(bindings, owner.chain)
                ? this.#createBindingSync(bindings, path, owner)
                : this.#createBinding(bindings, path, owner);
        }
        const frame = listFrame(bindings, path, owner);
        return (async () => {
            const elements = await Promise.allSettled(
                bindings.map(async binding => this.#create(binding, path, frame))
            );
            validateAllSettled(elements);
            return completeList(
                frame,
                elements.map(({ value }) => value)
            );
        })();
    }

    /**
     * Synchronous version of {@link #create}.
     *
     * @param bindings - binding, or a list's bindings
     * @param path - request path to the id
     * @param owner - place of the value it is created for
     * @returns created value
     */
    #createSync(
        bindings: GenericBinding | readonly GenericBinding[],
        path: RequestPath,
        owner: CreationFrame
    ): Output {
        if (!isBindingList(bindings)) {
            return this.#createBindingSync(bindings, path, owner);
        }
        const frame = listFrame(bindings, path, owner);
        return completeList(
            frame,
            bindings.map(binding => this.#createBindingSync(binding, path, frame))
        );
    }

    /**
     * Asynchronously create a binding: every dependency first, then the provider is called with them.
     *
     * Takes the value from its scope's cache when it is there, without waiting for its deferred dependencies. Those may
     * be waiting for this very request, e.g. when two dependents share the value, or when a supplier is called while they
     * are created. Whatever relies on the value fails if they do, see {@link relyOn}.
     *
     * @param binding - binding to create
     * @param path - request path to the binding
     * @param owner - place of the value it is created for
     * @returns created value
     * @rejects {unknown} if its provider fails, or a dependency's
     */
    async #createBinding(
        binding: GenericBinding,
        path: RequestPath,
        owner: CreationFrame
    ): Promise<Output> {
        // Synchronous up to where the value is cached, so no other request creates it in between
        const cache = this.#cacheOf(binding, owner.chain);
        const cached = cache?.get(binding);
        if (cached) {
            const output = await cached.output!;
            relyOn(owner, cached);
            return output;
        }

        assertCallerSucceeds(binding, owner.chain);

        const frame = bindingFrame(binding, path, owner);
        if (cache) {
            cacheCreation(cache, binding, frame.creation);
        }
        const output = this.#callProvider(binding, frame);
        frame.creation.output = output;
        try {
            return await output;
        } catch (err) {
            failCreation(frame.creation, err);
            throw err;
        }
    }

    async #callProvider(binding: GenericBinding, frame: CreationFrame): Promise<Output> {
        const dependencies = await Promise.allSettled(
            binding.dependencyIds.map(
                async (dependencyId): Promise<Output> =>
                    dependencyId.annotations.deferred
                        ? [deferDependency(binding, dependencyId, frame).promise]
                        : this.#getDependency(binding, dependencyId, frame)
            )
        );
        validateAllSettled(dependencies);

        const parameters = dependencies.map(({ value }) => value[0]);
        let value: unknown;
        try {
            value = binding.isAsync
                ? await binding.provider(...parameters)
                : binding.provider(...parameters);
        } catch (err) {
            throw this.#providerError(binding, err, frame.path);
        }
        return this.#completeBinding(binding, frame, value);
    }

    /**
     * Synchronous version of {@link #createBinding}. For the most part, logic is the same (just without promises)
     * and can defer to documentation in that method for detail.
     *
     * In general this method is preferred due to simplicity (no promise race conditions) and to ensure sync support
     * for suppliers.
     *
     * @param binding - binding to create, which `#isSyncNow` or `check()` found can be
     * @param path - request path to the binding
     * @param owner - place of the value it is created for
     * @returns created value
     * @throws {HaywireNotCreatedYetError} if it can't be yet, or whatever its provider or a dependency's throws
     */
    #createBindingSync(binding: GenericBinding, path: RequestPath, owner: CreationFrame): Output {
        const cache = this.#cacheOf(binding, owner.chain);
        const cached = cache?.get(binding);
        if (cached && isCreated(cached)) {
            relyOn(owner, cached);
            return cached.output;
        }
        if (cached || binding.isAsync) {
            // `check()` accepts a sync supplier of an eager value, and one that leads back to the binding whose provider
            // was given it. A provider can call either before that value exists.
            throw new HaywireNotCreatedYetError(binding.outputId, requestPathIds(path));
        }

        assertCallerSucceeds(binding, owner.chain);

        const frame = bindingFrame(binding, path, owner);
        if (cache) {
            cacheCreation(cache, binding, frame.creation);
        }
        try {
            return this.#callProviderSync(binding, frame);
        } catch (err) {
            failCreation(frame.creation, err);
            throw err;
        }
    }

    #callProviderSync(binding: GenericBinding, frame: CreationFrame): Output {
        const parameters = binding.dependencyIds.map(dependencyId => {
            if (dependencyId.annotations.deferred) {
                return deferDependency(binding, dependencyId, frame).promise;
            }
            const [parameter] = this.#getDependencySync(binding, dependencyId, frame);
            return parameter;
        });
        let value: unknown;
        try {
            value = binding.provider(...parameters);
        } catch (err) {
            throw this.#providerError(binding, err, frame.path);
        }
        return this.#completeBinding(binding, frame, value);
    }

    /**
     * Check the value a provider returned, and make it available.
     *
     * @param binding - binding that was created
     * @param frame - place of its value
     * @param value - value its provider returned
     * @returns the value
     */
    #completeBinding(binding: GenericBinding, frame: CreationFrame, value: unknown): Output {
        validateProviderOutput(binding.outputId, value, frame.path);
        if (binding.scope === singletonScope || binding.scope === eagerSingletonScope) {
            const instances = isListId(binding.outputId) ? (value as unknown[]) : [value];
            for (const instance of instances) {
                if (instance !== null && instance !== undefined) {
                    this.#singletonInstances.push({ binding, instance });
                }
            }
        }
        const output: Output = [value];
        frame.creation.output = output;
        return output;
    }

    /**
     * Provide a dependency, creating it if need be.
     *
     * @param binding - binding that declares it
     * @param dependencyId - dependency as declared. A deferred one is created now.
     * @param owner - place of the binding's value
     * @returns value to give to the provider
     */
    #getDependency(
        binding: GenericBinding,
        dependencyId: GenericHaywireId,
        owner: CreationFrame
    ): Output | Promise<Output> {
        const path: RequestPath = { id: dependencyId, parent: owner.path };
        return (
            this.#existingDependency(binding, dependencyId, path, owner) ??
            this.#create(this.#requestOf(dependencyId), path, owner)
        );
    }

    /**
     * Synchronous version of {@link #getDependency}.
     *
     * @param binding - binding that declares it
     * @param dependencyId - dependency as declared. A deferred one is created now.
     * @param owner - place of the binding's value
     * @returns value to give to the provider
     */
    #getDependencySync(
        binding: GenericBinding,
        dependencyId: GenericHaywireId,
        owner: CreationFrame
    ): Output {
        const path: RequestPath = { id: dependencyId, parent: owner.path };
        return (
            this.#existingDependency(binding, dependencyId, path, owner) ??
            this.#createSync(this.#requestOf(dependencyId), path, owner)
        );
    }

    /**
     * Provide a dependency that takes no creating: a supplier, or a value on the way to the deferred dependency this chain
     * creates. A supplier comes first, since it supplies a new instance rather than that one.
     *
     * @param binding - binding that declares the dependency
     * @param dependencyId - dependency as declared
     * @param path - request path to the dependency
     * @param owner - place of the binding's value
     * @returns value to give to the provider, `null` when it has to be created
     */
    #existingDependency(
        binding: GenericBinding,
        dependencyId: GenericHaywireId,
        path: RequestPath,
        owner: CreationFrame
    ): Output | null {
        const { supplier } = dependencyId.annotations;
        if (typeof supplier === 'object') {
            // Only a supplier that propagates scope holds on to the request of its binding: the supplier scope for a
            // binding isolated in one, which is all it sees of the request.
            const { requestCache, supplierCache } = owner.chain;
            const bindingCache =
                binding.scope === isolatedRequestScope ? supplierCache : requestCache;
            return [
                this.#supplier({
                    dependencyId,
                    path,
                    isSync: supplier.sync,
                    propagatedCache: supplier.propagateScope ? bindingCache : null,
                    caller: owner.caller,
                }),
            ];
        }
        const reused = owner.chain.reusable.get(dependencyId.baseId());
        if (!reused) {
            return null;
        }
        relyOn(owner, reused);
        return reused.output as Output;
    }

    /**
     * Create a supplier. Each call is a request of its own, with a new supplier scope.
     *
     * @param params - required params
     * @param params.dependencyId - supplier dependency as declared
     * @param params.path - request path to the dependency
     * @param params.isSync - whether it returns the value itself, rather than a promise
     * @param params.propagatedCache - request scoped values its requests share, `null` to start new ones
     * @param params.caller - value whose provider is given the supplier
     * @returns function that supplies the value
     */
    #supplier({
        dependencyId,
        path,
        isSync,
        propagatedCache,
        caller,
    }: {
        dependencyId: GenericHaywireId;
        path: RequestPath;
        isSync: boolean;
        propagatedCache: ScopeCache | null;
        caller: Caller | null;
    }): () => unknown {
        // Forgotten once created, so a supplier kept for long doesn't keep the values that waited for it
        let runningCaller = caller;
        const findCaller = (): Caller | null => {
            if (!isCalledByProvider(runningCaller)) {
                runningCaller = null;
            }
            return runningCaller;
        };
        if (isSync) {
            return () => {
                const scopeCache: ScopeCache = new Map();
                return this.#getSyncId(dependencyId, propagatedCache ?? scopeCache, scopeCache, {
                    path,
                    caller: findCaller(),
                });
            };
        }
        return async () => {
            const scopeCache: ScopeCache = new Map();
            return this.#getMaybeSyncId(dependencyId, propagatedCache ?? scopeCache, scopeCache, {
                path,
                caller: findCaller(),
            });
        };
    }

    /**
     * Sync version of {@link preloadAsync}.
     *
     * Similar to `preload`, technically safe to invoke multiple times, but short-circuits on following requests
     * to improve performance.
     *
     * Ensures that container is wired before any loading.
     */
    #preload(): void {
        this.#assertNotDisposed();
        if (this.#preloaded) {
            return;
        }
        this.wire();

        const reqScope: ScopeCache = new Map();
        const requestSingleton = (binding: GenericBinding): void => {
            const dependencies = this.#singletonMap.get(binding)!;
            for (const dependency of dependencies) {
                requestSingleton(dependency);
            }
            this.#getSync({
                bindings: binding,
                path: { id: binding.outputId, parent: null },
                caller: null,
                requestCache: reqScope,
                supplierCache: reqScope,
            });
        };
        for (const binding of this.#singletonMap.keys()) {
            requestSingleton(binding);
        }

        this.#preloaded = Promise.resolve();
    }

    /**
     * Expose private field via a symbol to provide close to private functionality,
     * while still being accessible in the same file so it can be properly exposed in the {@link SyncContainer}.
     *
     * @returns normally private preload reference.
     */
    protected get [preloadSyncSym](): () => void {
        return this.#preload.bind(this);
    }

    /**
     * Eager request bindings to create at the start of a request for `bindings`.
     *
     * Eager bindings can reach each other, and themselves, through suppliers and deferred dependencies.
     * Those already being created earlier in the request are skipped, which ends the cycle.
     *
     * @param request - request that starts
     * @returns eager bindings to create, and the bindings being created while they are
     */
    #eagerRequestsFor(request: ContainerRequest): {
        eagerBindings: GenericBinding[];
        creating: ReadonlySet<GenericBinding>;
    } {
        const bindings = [request.bindings].flat();
        const creating = new Set([...(request.creatingEager ?? []), ...bindings]);
        const eagerBindings = new Set(bindings.flatMap(binding => this.#requestMap.get(binding)!));
        return { eagerBindings: [...eagerBindings.difference(creating)], creating };
    }

    /**
     * Handle a request, from the container or from a supplier.
     *
     * If it is the beginning of a request (rather than a scope-propagating supplier) create all eager request values first.
     * Then create the requested value and its deferred dependencies, synchronously if possible.
     *
     * @param request - what to create, and where
     * @returns promise of the value, with all of its deferred dependencies created
     * @rejects {unknown} if a provider fails
     */
    async #getMaybeSync(request: ContainerRequest): Promise<unknown> {
        const { path, requestCache, supplierCache } = request;
        if (requestCache === supplierCache) {
            const { eagerBindings, creating } = this.#eagerRequestsFor(request);
            validateAllSettled(
                await Promise.allSettled(
                    eagerBindings.map(async eagerBinding =>
                        this.#getMaybeSync({
                            bindings: eagerBinding,
                            // Eager bindings are not dependencies of the requested binding, so start their own path
                            path: { id: eagerBinding.outputId, parent: null },
                            creatingEager: creating,
                            caller: request.caller,
                            requestCache,
                            supplierCache,
                        })
                    )
                )
            );
        } else {
            // A supplier that continues a request. Starts once the provider that calls it has returned, if it is sync, as one
            // with a request of its own does by the wait above. So it finds that provider's value rather than create another.
            await Promise.resolve();
        }

        // Checked after the eager values are created, which may leave nothing async
        if ([request.bindings].flat().every(binding => this.#isSyncNow(binding, request))) {
            return this.#getSyncChain(request);
        }
        const frame = requestFrame(request);
        const [value] = await this.#completeChain(frame.chain, async () =>
            this.#create(request.bindings, path, frame)
        );
        return value;
    }

    /**
     * Create a value, then the deferred dependencies declared on the way to it, each in a chain of its own.
     *
     * Generally speaking, a failure anywhere means the entire chain failed. Every deferred dependency still to be created is
     * then rejected, whether creating one failed or a provider did before they were started. Otherwise a value that
     * outlives the request, such as a singleton, would wait for them forever.
     *
     * @param chain - chain to complete
     * @param create - creates the value
     * @returns created value
     * @rejects {unknown} if a provider fails
     */
    async #completeChain(
        chain: RequestChain,
        create: () => Output | Promise<Output>
    ): Promise<Output> {
        try {
            const output = await create();
            validateAllSettled(
                await Promise.allSettled(
                    chain.deferredRequests.map(async deferredRequest => {
                        const frame = deferredFrame(deferredRequest);
                        const [value] = await this.#completeChain(frame.chain, async () =>
                            this.#getDependency(
                                deferredRequest.binding,
                                deferredRequest.dependencyId,
                                frame
                            )
                        );
                        resolveDeferred(deferredRequest, value);
                    })
                )
            );
            return output;
        } catch (err) {
            for (const deferredRequest of chain.deferredRequests) {
                rejectDeferred(deferredRequest, err);
            }
            throw err;
        }
    }

    async #getMaybeSyncId(
        id: GenericHaywireId,
        requestCache: ScopeCache,
        supplierCache: ScopeCache,
        supplier: Pick<ContainerRequest, 'caller' | 'path'> | null = null
    ): Promise<unknown> {
        this.#assertNotDisposed();
        const creation = createCreation();
        const request = this.#getMaybeSync({
            bindings: this.#requestOf(id),
            path: { id, parent: null },
            caller: null,
            requestCache,
            supplierCache,
            creation,
            ...supplier,
        });
        this.#activeRequests.add(request);
        try {
            const value = await request;
            if (!supplier) {
                // Not for a supplier, which may be called while creating what this would wait for
                await settled(creation);
            }
            return value;
        } finally {
            this.#activeRequests.delete(request);
        }
    }

    /**
     * Sync version of {@link #getMaybeSync}. Because deferred values use promises, it is actually impossible to _really_
     * resolve them in the same event loop as returning this instance. However, they will be resolved on the next event loop.
     *
     * Fundamentally this is acceptable, as deferred dependencies should be treated as _eventually_ resolving anyways.
     *
     * An eager value that can't be created synchronously is skipped: only an async supplier can reach it, which creates it
     * when called.
     *
     * @param request - what to create, and where
     * @returns created value, with all deferred requests immediately resolving on the next event loop
     * @throws {unknown} if a provider fails, also one of a deferred dependency
     */
    #getSync(request: ContainerRequest): unknown {
        const { requestCache, supplierCache } = request;
        if (requestCache === supplierCache) {
            const { eagerBindings, creating } = this.#eagerRequestsFor(request);
            for (const eagerBinding of eagerBindings) {
                if (this.#isSyncNow(eagerBinding, request)) {
                    this.#getSync({
                        bindings: eagerBinding,
                        // Eager bindings are not dependencies of the requested binding, so start their own path
                        path: { id: eagerBinding.outputId, parent: null },
                        creatingEager: creating,
                        caller: request.caller,
                        requestCache,
                        supplierCache,
                    });
                }
            }
        }
        return this.#getSyncChain(request);
    }

    #getSyncChain(request: ContainerRequest): unknown {
        const frame = requestFrame(request);
        const [value] = this.#completeChainSync(frame.chain, () =>
            this.#createSync(request.bindings, request.path, frame)
        );
        return value;
    }

    /**
     * Synchronous version of {@link #completeChain}.
     *
     * @param chain - chain to complete
     * @param create - creates the value
     * @returns created value
     * @throws {unknown} if a provider fails
     */
    #completeChainSync(chain: RequestChain, create: () => Output): Output {
        try {
            const output = create();
            for (const deferredRequest of chain.deferredRequests) {
                const frame = deferredFrame(deferredRequest);
                const [value] = this.#completeChainSync(frame.chain, () =>
                    this.#getDependencySync(
                        deferredRequest.binding,
                        deferredRequest.dependencyId,
                        frame
                    )
                );
                resolveDeferred(deferredRequest, value);
            }
            return output;
        } catch (err) {
            for (const deferredRequest of chain.deferredRequests) {
                rejectDeferred(deferredRequest, err);
            }
            throw err;
        }
    }

    #getSyncId(
        id: GenericHaywireId,
        requestCache: ScopeCache,
        supplierCache: ScopeCache,
        supplier: Pick<ContainerRequest, 'caller' | 'path'> | null = null
    ): unknown {
        this.#assertNotDisposed();
        return this.#getSync({
            bindings: this.#requestOf(id),
            path: { id, parent: null },
            caller: null,
            requestCache,
            supplierCache,
            ...supplier,
        });
    }

    /**
     * Expose private field via a symbol to provide close to private functionality,
     * while still being accessible in the same file so it can be properly exposed in the {@link SyncContainer}.
     *
     * @returns normally private getSync method
     */
    protected get [getSyncSym](): (
        id: GenericHaywireId,
        requestCache: ScopeCache,
        supplierCache: ScopeCache
    ) => unknown {
        return this.#getSyncId.bind(this);
    }

    protected get [getBoundIdSym](): (idOrClass: GenericHaywireId) => GenericOutputHaywireId {
        return this.#getBoundId.bind(this);
    }

    /**
     * Find the output id that a requested id or class is bound as.
     *
     * @param idOrClass - what the caller asked the container for
     * @returns output id
     * @throws {HaywireProviderMissingError} when nothing is bound for it
     */
    #getBoundId(idOrClass: GenericHaywireId): GenericOutputHaywireId {
        const id = normalizeOutputId(unsafeIdentifier(idOrClass)) as GenericOutputHaywireId;
        if (!this.#isBound(id)) {
            throw this.#providerMissingError([id]);
        }
        return id;
    }

    #isBound(outputId: GenericOutputHaywireId): boolean {
        return isListId(outputId)
            ? this.#idToListBindings.has(outputId)
            : this.#idToBinding.has(outputId);
    }

    #providerMissingError(
        missingIds: GenericOutputHaywireId[],
        dependentIds?: HaywireProviderMissingError['dependentIds']
    ): HaywireProviderMissingError {
        const outputIds = [...this.#bindings].map(binding => binding.outputId);
        return new HaywireProviderMissingError(
            missingIds,
            dependentIds,
            findLaxerIds(missingIds, outputIds)
        );
    }
}

/**
 * Extension of Container that also supports all methods in a synchronous manner.
 * Also supports async for general consistency, although all computation is fundamentally synchronous under the hood.
 *
 * @see {@link Container} for more documentation
 *
 * @template Outputs
 */
export class SyncContainer<Outputs extends [Extendable]> extends Container<Outputs> {
    /**
     * Create a synchronous container from module bindings.
     *
     * @param bindings - module bindings to create container from
     * @param listBindings - map of base id to list bindings
     * @param options - how the container handles provider errors
     * @returns synchronous container (that also supports async)
     */
    public static override [createContainerSym]?<Outputs extends [Extendable]>(
        bindings: ReadonlyMap<GenericBaseHaywireId, GenericBinding>,
        listBindings: ReadonlyMap<GenericBaseHaywireId, readonly GenericBinding[]>,
        options: ContainerOptions
    ): SyncContainer<Outputs> {
        return new SyncContainer<Outputs>(bindings, listBindings, options);
    }

    /**
     * Sync version of {@link Container#preloadAsync}.
     *
     * Instantiates all eager singletons.
     */
    public preload(): void {
        this[preloadSyncSym]();
    }

    /**
     * Sync version of {@link get}.
     *
     * Type checking enforces that the requested identifier exists in the container, and translates requested id to response type.
     *
     * Will preload all singletons if not already done.
     */
    public get<IdOrClass extends GenericHaywireId | IsClass>(
        idOrClass: IdOrClass & Invalid<ValidateRequest<Outputs, IdOrClass>>
    ): IdOrClass extends GenericHaywireId
        ? HaywireIdType<OutputHaywireId<IdOrClass>>
        : RequestedType<IdOrClass>;
    public get<Id extends GenericHaywireId>(idOrClass: Id): HaywireIdType<OutputHaywireId<Id>> {
        const id = this[getBoundIdSym](idOrClass);
        this[preloadSyncSym]();
        const requestCache: ScopeCache = new Map();
        return this[getSyncSym](id, requestCache, requestCache) as HaywireIdType<
            OutputHaywireId<Id>
        >;
    }
}

export type GenericContainer = Container<[Extendable]>;

export const isSyncContainer = <Outputs extends [Extendable]>(
    container: Container<Outputs>
): container is SyncContainer<Outputs> => container instanceof SyncContainer;

export const createSyncContainer = SyncContainer[createContainerSym]!;
// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Its key is a module-private symbol: this hides the static from every other module
delete SyncContainer[createContainerSym];

export const createAsyncContainer = Container[createContainerSym]!;
// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Its key is a module-private symbol: this hides the static from every other module
delete Container[createContainerSym];

export const addBoundInstances = Container[addBoundInstancesSym]!;
// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Its key is a module-private symbol: this hides the static from every other module
delete Container[addBoundInstancesSym];
