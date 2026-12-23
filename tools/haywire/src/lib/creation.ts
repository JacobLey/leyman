import type { DeferredPromise } from 'p-defer';
import type { GenericBinding } from '#binding';
import type { GenericBaseHaywireId, GenericHaywireId } from '#identifier';
import pDefer from 'p-defer';

/**
 * A provider's value in a tuple, so a value that is itself a promise isn't awaited (not a recommended pattern, but
 * supported nonetheless).
 */
export type Output = readonly [value: unknown];

/**
 * Ids followed from the requested id to the binding being created, each as its dependent declared it.
 * Only read when a provider's value fails validation, so it is a linked list: extending it is a single allocation.
 */
export interface RequestPath {
    readonly id: GenericHaywireId;
    readonly parent: RequestPath | null;
}

/**
 * Convert a request path to the ids it followed.
 *
 * @param path - request path, ending at the binding being created
 * @returns ids from the requested id to the binding being created
 */
export const requestPathIds = (path: RequestPath): GenericHaywireId[] => {
    const ids: GenericHaywireId[] = [];
    for (let node: RequestPath | null = path; node; node = node.parent) {
        ids.push(node.id);
    }
    return ids.toReversed();
};

/**
 * A value being created, or already created, and what it still waits for.
 *
 * A value is handed out as soon as its provider returns, while the deferred dependencies it was given (or that something
 * it was created from was given) are still to be created. Those are its `pending` requests. If one fails the value is
 * broken, so every creation relying on that request fails with it, and leaves the cache it is in.
 */
export interface Creation {
    /**
     * The value once its provider has returned, a promise of it until then. `null` while a sync provider runs, or is
     * given its dependencies, which only a sync supplier can come across.
     */
    output: Output | Promise<Output> | null;
    /**
     * Deferred dependencies still to be created, of this value and of everything it was created from.
     */
    readonly pending: Set<DeferredRequest>;
    failure: { readonly error: unknown } | null;
    /**
     * Removes the value from its scope's cache, `null` for a value not in one.
     */
    evict: (() => void) | null;
    /**
     * Told when nothing is pending anymore, or something failed. Only set by {@link settled}.
     */
    waiting: DeferredPromise<void> | null;
}

/**
 * A value being created, with those that wait for it. Its provider may call a supplier, on behalf of all of them.
 * A linked list, as {@link RequestPath} is.
 */
export interface Caller {
    readonly binding: GenericBinding;
    readonly creation: Creation;
    readonly parent: Caller | null;
}

/**
 * Values shared by requests for a binding, one for each scope that keeps values.
 */
export type ScopeCache = Map<GenericBinding, Creation>;

/**
 * The part of a request that creates one value and everything it depends on, up to deferred dependencies. Each of those
 * is created afterwards by a chain of its own, once every provider of this one has returned.
 */
export interface RequestChain {
    /**
     * Request scoped values, shared by every chain of the request.
     */
    readonly requestCache: ScopeCache;
    /**
     * Supplier scoped values. The same as `requestCache`, unless a supplier continues the request of its binding.
     */
    readonly supplierCache: ScopeCache;
    /**
     * Values on the way to the deferred dependency this chain creates, by id. It is given those rather than new ones,
     * which is how a circular dependency ends.
     */
    readonly reusable: ReadonlyMap<GenericBaseHaywireId, Creation>;
    /**
     * Deferred dependency this chain creates, `null` for a new request.
     */
    readonly deferred: DeferredRequest | null;
    /**
     * Value whose provider called the supplier that started this request, `null` if none did. If it fails, or one that
     * waits for it does, this request fails too when it needs that value. Creating it again would call the supplier
     * again, and so on without end.
     */
    readonly caller: Caller | null;
    /**
     * Deferred dependencies declared in this chain, to create next.
     */
    readonly deferredRequests: DeferredRequest[];
}

/**
 * A creation's place in its chain.
 */
export interface CreationFrame {
    readonly creation: Creation;
    /**
     * The value as a caller of the suppliers it is given. For a list or a whole request, the value that waits for it.
     */
    readonly caller: Caller | null;
    /**
     * Id the value can be reused as (see {@link RequestChain.reusable}). `null` for one binding of a list, which is only
     * part of the value of its id.
     */
    readonly baseId: GenericBaseHaywireId | null;
    readonly path: RequestPath;
    /**
     * What the value is created for, `null` at the start of the chain.
     */
    readonly owner: CreationFrame | null;
    readonly chain: RequestChain;
}

/**
 * The promise given to a provider for a deferred dependency.
 */
export interface DeferredRequest extends DeferredPromise<unknown> {
    /**
     * Binding that declared the dependency, with its place in its chain.
     */
    readonly binding: GenericBinding;
    readonly owner: CreationFrame;
    readonly dependencyId: GenericHaywireId;
    /**
     * Every creation that relies on it, the inverse of {@link Creation.pending}.
     */
    readonly dependents: Set<Creation>;
}

/**
 * Start tracking a value.
 *
 * @returns creation without a value yet
 */
export const createCreation = (): Creation => ({
    output: null,
    pending: new Set(),
    failure: null,
    evict: null,
    waiting: null,
});

/**
 * Keep a value for later requests of its scope, until it fails.
 *
 * Done before anything is created for the value. A provider can call a sync supplier that leads back to it, which would
 * create the value again, and so on without end.
 *
 * @param cache - cache of the binding's scope
 * @param binding - binding the value is for
 * @param creation - creation to keep
 */
export const cacheCreation = (
    cache: ScopeCache,
    binding: GenericBinding,
    creation: Creation
): void => {
    cache.set(binding, creation);
    creation.evict = () => {
        // Another request may have created it again since
        if (cache.get(binding) === creation) {
            cache.delete(binding);
        }
    };
};

/**
 * Whether a value can be read without waiting for it.
 *
 * @param creation - creation to read
 * @returns whether its provider has returned
 */
export const isCreated = (creation: Creation): creation is Creation & { output: Output } =>
    Array.isArray(creation.output);

/**
 * Make a creation rely on a deferred request, with everything it is created for: its owners, and when its chain creates a
 * deferred dependency, all that rely on that one.
 *
 * @param frame - place of the creation
 * @param request - deferred request it relies on
 */
const addPending = (frame: CreationFrame, request: DeferredRequest): void => {
    const add = (creation: Creation): void => {
        creation.pending.add(request);
        request.dependents.add(creation);
    };
    for (let current: CreationFrame | null = frame; current; current = current.owner) {
        add(current.creation);
    }
    const { deferred } = frame.chain;
    if (deferred) {
        for (const dependent of deferred.dependents) {
            add(dependent);
        }
    }
};

/**
 * Whether a supplier is called while a value it was created for still is, rather than by something that kept it.
 *
 * @param caller - value whose provider was given the supplier
 * @returns whether its provider, or that of a value waiting for it, is still to return
 */
export const isCalledByProvider = (caller: Caller | null): boolean => {
    for (let current = caller; current; current = current.parent) {
        if (!isCreated(current.creation) && !current.creation.failure) {
            return true;
        }
    }
    return false;
};

/**
 * Create the promise passed to a provider for a deferred dependency, and queue the dependency in its chain.
 *
 * If the dependency fails, so does the request it is created for: its chain rejects the promise only while throwing that
 * error itself. So the promise is marked as handled, and a provider can store it without watching for a failure.
 * That holds for this very promise, not for one derived from it, so give the provider this one.
 *
 * @param binding - binding that declares the dependency
 * @param dependencyId - dependency as declared
 * @param owner - place of the binding's value
 * @returns the request, whose promise is for the provider
 */
export const deferDependency = (
    binding: GenericBinding,
    dependencyId: GenericHaywireId,
    owner: CreationFrame
): DeferredRequest => {
    const request: DeferredRequest = {
        ...pDefer(),
        binding,
        owner,
        dependencyId,
        dependents: new Set(),
    };
    // eslint-disable-next-line unicorn/prefer-await -- Attaches a handler without waiting for the promise
    request.promise.catch(() => {});
    owner.chain.deferredRequests.push(request);
    addPending(owner, request);
    return request;
};

/**
 * Create a value from one that already exists, so it waits for the same deferred dependencies.
 *
 * @param frame - place of the value being created
 * @param source - value it takes
 * @throws {unknown} the error the existing value failed with after its provider returned
 */
export const relyOn = (frame: CreationFrame, source: Creation): void => {
    if (source.failure) {
        throw source.failure.error;
    }
    for (const request of source.pending) {
        addPending(frame, request);
    }
};

/**
 * Mark a value as broken, so nothing else uses it.
 *
 * @param creation - creation that failed
 * @param error - error it failed with
 */
export const failCreation = (creation: Creation, error: unknown): void => {
    creation.failure ??= { error };
    creation.evict?.();
    creation.waiting?.reject(error);
};

/**
 * Give a deferred dependency its value. What the value itself still waits for has already been added to every dependent,
 * as its chain created it.
 *
 * @param request - request whose chain is complete
 * @param value - created value
 */
export const resolveDeferred = (request: DeferredRequest, value: unknown): void => {
    for (const dependent of request.dependents) {
        dependent.pending.delete(request);
        if (dependent.pending.size === 0) {
            dependent.waiting?.resolve();
        }
    }
    request.dependents.clear();
    request.resolve(value);
};

/**
 * Fail a deferred dependency, and every value that relies on it. Does nothing to one that has its value.
 *
 * @param request - request that won't get a value
 * @param error - reason, thrown to everything that waits for it
 */
export const rejectDeferred = (request: DeferredRequest, error: unknown): void => {
    for (const dependent of request.dependents) {
        failCreation(dependent, error);
    }
    request.dependents.clear();
    request.reject(error);
};

/**
 * Wait for the deferred dependencies a value relies on, which other requests may be creating.
 *
 * Only for a value handed to the caller of the container. A request made while creating a value must not wait: what it
 * waits for may itself be waiting for that value.
 *
 * @param creation - creation whose provider has returned
 * @returns promise that resolves once nothing is pending
 * @rejects {unknown} the error of the deferred dependency that failed
 */
export const settled = async (creation: Creation): Promise<void> => {
    if (creation.failure) {
        throw creation.failure.error;
    }
    if (creation.pending.size === 0) {
        return;
    }

    creation.waiting = pDefer();
    await creation.waiting.promise;
};

/**
 * Values a deferred dependency can be given instead of new ones: everything on the way to it.
 *
 * Every provider on the way has returned by the time its chain creates its deferred dependencies.
 *
 * @param request - deferred request
 * @returns creations by id
 */
export const reusableCreations = (
    request: DeferredRequest
): ReadonlyMap<GenericBaseHaywireId, Creation> => {
    const reusable = new Map(request.owner.chain.reusable);
    for (let frame: CreationFrame | null = request.owner; frame; frame = frame.owner) {
        if (frame.baseId) {
            reusable.set(frame.baseId, frame.creation);
        }
    }
    return reusable;
};
