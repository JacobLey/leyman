import type { GenericHaywireId } from '#identifier';

/**
 * Generic class to represent errors explicitly thrown by Haywire
 * rather than a provider or other JavaScript failure.
 *
 * All instances of this error will be of a subclass with a more specific failure reason.
 */
export abstract class HaywireError extends Error {}

/**
 * Message suffix naming the path a request followed to the failing binding.
 *
 * @param requestPath - ids from the requested id to the binding that failed
 * @returns message suffix naming the path, or nothing when the binding was requested directly
 */
const requestedVia = (requestPath: readonly GenericHaywireId[]): string =>
    requestPath.length > 1
        ? ` (requested via ${requestPath.map(id => id.toString()).join(' -> ')})`
        : '';

/**
 * Set `requestPath` as a non-enumerable property. Node prints an error's enumerable properties when it crashes the
 * process, and doesn't use ids' custom inspect there, so a path would add a dozen lines per id before the cause.
 *
 * @param error - error to set the path on
 * @param requestPath - ids from the requested id to the failing binding
 */
const hideRequestPath = (error: Error, requestPath: readonly GenericHaywireId[]): void => {
    Object.defineProperty(error, 'requestPath', { value: requestPath });
};

/**
 * Describe a value for a message. Never throws, so a strange value can't hide the error it is part of.
 *
 * @param value - any value, such as one a provider threw
 * @returns an error's message, otherwise the value as a string
 */
export const describeValue = (value: unknown): string => {
    if (Error.isError(value)) {
        return value.message;
    }
    try {
        return String(value);
    } catch {
        // For example `Object.create(null)`, which has no `toString()`
        return typeof value;
    }
};

const stringifyIds = (ids: readonly GenericHaywireId[]): string =>
    ids
        .map(id => id.toString())
        .toSorted((a, b) => a.localeCompare(b, 'en'))
        .join(', ');

/**
 * Generic class to represent validation failures when setting up the
 * bindings and module for Haywire.
 *
 * All instances of this error will be of a subclass with a more specific failure reason.
 */
export abstract class HaywireModuleValidationError extends HaywireError {}

/**
 * Error thrown when two different bindings both provide the same output value.
 * Haywire will not be able to determine which is the correct provider for the requested type
 * so rejects when merging the bindings in the module.
 *
 * Using Haywire with TypeScript should avoid getting this error, as duplicates are caught as compile time.
 */
export class HaywireDuplicateOutputError extends HaywireModuleValidationError {
    public readonly outputIds: GenericHaywireId[];
    public constructor(outputIds: GenericHaywireId[]) {
        super(`Duplicate output identifier for module: ${stringifyIds(outputIds)}`);
        this.name = 'HaywireDuplicateOutputError';
        this.outputIds = outputIds;
    }
}

/**
 * Error thrown when replacing a binding on a module that has no binding for that output.
 */
export class HaywireBindingNotFoundError extends HaywireModuleValidationError {
    public readonly outputIds: GenericHaywireId[];
    public constructor(outputIds: HaywireBindingNotFoundError['outputIds']) {
        super(`No existing binding to replace for module: ${stringifyIds(outputIds)}`);
        this.name = 'HaywireBindingNotFoundError';
        this.outputIds = outputIds;
    }
}

/**
 * Generic error thrown when validating the container before use.
 *
 * All instances of this error will be of a subclass with a more specific failure reason.
 */
export abstract class HaywireContainerValidationError extends HaywireError {}

// The rules `container.check()` applies to a cycle, so the message says how to fix one
const cycleHint =
    'A cycle needs a dependency marked `.deferred()`, and one that closes through a supplier also needs a singleton on it, or a request scope with every supplier on it propagating scope';

/**
 * Error thrown when a circular dependency is discovered in the container.
 * This is effectively a "Chicken and Egg" problem where providers have dependencies on eachother
 * and it is never possible to have the first value.
 *
 * Ideally this should be addressed by refactoring to remove the circular dependency altogether.
 * If that is not possible, use `identifier.deferred()` for one of the dependencies, to generate a promise
 * that will be resolved later with the circularly generated value.
 */
export class HaywireCircularDependencyError extends HaywireContainerValidationError {
    public readonly circularChains: GenericHaywireId[][];
    public constructor(circularChains: GenericHaywireId[][]) {
        const uniqueChains = HaywireCircularDependencyError.#uniqueChains(circularChains);
        const sortedChains = HaywireCircularDependencyError.#sortChains(uniqueChains);
        super(
            `Circular dependencies detected in container: ${sortedChains
                .map(({ message }) => message)
                .join(', ')}. ${cycleHint}`
        );
        this.name = 'HaywireCircularDependencyError';
        this.circularChains = sortedChains.map(({ chain }) => chain);
    }

    static #uniqueChains(circularChains: GenericHaywireId[][]): Set<GenericHaywireId>[] {
        const uniqueChains: Set<GenericHaywireId>[] = [];
        for (const circularChain of circularChains) {
            const circularSet = new Set(circularChain);
            if (
                uniqueChains.every(uniqueChain => {
                    if (uniqueChain.size !== circularSet.size) {
                        return true;
                    }
                    for (const id of circularSet) {
                        if (!uniqueChain.has(id)) {
                            return true;
                        }
                    }
                    return false;
                })
            ) {
                uniqueChains.push(circularSet);
            }
        }
        return uniqueChains;
    }

    static #sortChains(chains: Set<GenericHaywireId>[]): {
        chain: GenericHaywireId[];
        message: string;
    }[] {
        return chains
            .map(chain => {
                const chainWithMessage = [...chain].map(id => ({
                    id,
                    idStr: id.toString(),
                }));
                const permutations: (typeof chainWithMessage)[] = [];

                for (let i = 0; i < chainWithMessage.length; ++i) {
                    permutations.push([
                        ...chainWithMessage.slice(i),
                        ...chainWithMessage.slice(0, i),
                    ]);
                }

                return permutations
                    .map(permutation => ({
                        chain: permutation.map(({ id }) => id),
                        message: permutation.map(({ idStr }) => idStr).join('->'),
                    }))
                    .toSorted((a, b) => a.message.localeCompare(b.message, 'en'))[0]!;
            })
            .toSorted((a, b) => a.message.localeCompare(b.message, 'en'));
    }
}

/**
 * Error thrown when a synchronous supplier is declared for a provider that cannot reliably generate
 * these values synchronously.
 *
 * Either:
 * - Refactor the supplier to be asynchronous itself
 * - Refactor the dependency providers to become synchronous
 * - Use eager scoping to pre-compute an async dependency to be available synchronously.
 */
export class HaywireSyncSupplierError extends HaywireContainerValidationError {
    public readonly unsafeSupplierBindings: {
        /**
         * Output of the binding the supplier would request.
         */
        bindingOutputId: GenericHaywireId;
        /**
         * Supplier id, as declared in the dependencies of `dependentOutputId`'s binding.
         */
        supplierId: GenericHaywireId;
        /**
         * Output of the binding that declares the supplier.
         */
        dependentOutputId: GenericHaywireId;
        /**
         * Chain of dependencies from `bindingOutputId` to the binding that is async (and not eagerly created).
         * A single id when `bindingOutputId` is async itself.
         */
        asyncChain: GenericHaywireId[];
    }[];
    public constructor(unsafeSupplierBindings: HaywireSyncSupplierError['unsafeSupplierBindings']) {
        const sorted = unsafeSupplierBindings
            .map(unsafeBinding => ({
                unsafeBinding,
                message: `[output id: ${unsafeBinding.bindingOutputId.toString()}, dependency supplier id: ${unsafeBinding.supplierId.toString()}, needed by: ${unsafeBinding.dependentOutputId.toString()}, async: ${unsafeBinding.asyncChain.map(id => id.toString()).join('->')}]`,
            }))
            .toSorted((a, b) => a.message.localeCompare(b.message, 'en'));
        super(
            `Binding has dependency on synchronous supplier that must be async: ${sorted
                .map(({ message }) => message)
                .join(', ')}`
        );
        this.name = 'HaywireSyncSupplierError';
        this.unsafeSupplierBindings = sorted.map(({ unsafeBinding }) => unsafeBinding);
    }
}

/**
 * Error thrown when a container is constructed with declared dependencies that do not exist in the
 * the module's providers.
 *
 * Using Haywire with TypeScript should avoid getting this error, as missing providers are caught as compile time.
 */
export class HaywireProviderMissingError extends HaywireContainerValidationError {
    public readonly dependencyIds: GenericHaywireId[];
    /**
     * Output ids of the bindings that depend on each missing id.
     * Has no entry for an id that was requested from the container directly.
     */
    public readonly dependentIds: ReadonlyMap<GenericHaywireId, readonly GenericHaywireId[]>;
    /**
     * Output ids that are bound for each missing id, but allow `null` or `undefined` where it doesn't.
     * Has no entry for an id that isn't bound at all.
     */
    public readonly laxerIds: ReadonlyMap<GenericHaywireId, readonly GenericHaywireId[]>;
    public constructor(
        dependencyIds: HaywireProviderMissingError['dependencyIds'],
        // eslint-disable-next-line unicorn/prefer-options-parameter -- Already published as the second parameter
        dependentIds: HaywireProviderMissingError['dependentIds'] = new Map(),
        laxerIds: HaywireProviderMissingError['laxerIds'] = new Map()
    ) {
        super(
            `Providers missing for container: ${dependencyIds
                .map(id => {
                    const laxer = laxerIds.get(id) ?? [];
                    const dependents = dependentIds.get(id) ?? [];
                    const details = [
                        laxer.length > 0 && `only bound as ${stringifyIds(laxer)}`,
                        dependents.length > 0 && `needed by ${stringifyIds(dependents)}`,
                    ].filter(detail => detail !== false);
                    return details.length > 0
                        ? `${id.toString()} (${details.join(', ')})`
                        : id.toString();
                })
                .toSorted((a, b) => a.localeCompare(b, 'en'))
                .join(', ')}`
        );
        this.name = 'HaywireProviderMissingError';
        this.dependencyIds = dependencyIds;
        this.dependentIds = dependentIds;
        this.laxerIds = laxerIds;
    }
}

/**
 * Error thrown when a binding that is not singleton-scoped declares a disposer.
 * Containers only keep (and therefore only dispose) singleton instances, so the disposer would never run.
 */
export class HaywireDisposerScopeError extends HaywireContainerValidationError {
    public readonly outputIds: GenericHaywireId[];
    public constructor(outputIds: HaywireDisposerScopeError['outputIds']) {
        super(`Disposers declared for non-singleton bindings: ${stringifyIds(outputIds)}`);
        this.name = 'HaywireDisposerScopeError';
        this.outputIds = outputIds;
    }
}

/**
 * Error thrown when an instance is requested from a container that has been disposed.
 */
export class HaywireContainerDisposedError extends HaywireError {
    public constructor() {
        super('Container has been disposed');
        this.name = 'HaywireContainerDisposedError';
    }
}

/**
 * Generic class to represent failures to generate the requested value during a request.
 *
 * All instances of this error will be of a subclass with a more specific failure reason.
 */
export abstract class HaywireInstanceValidationError extends HaywireError {}

/**
 * Thrown when the provider returns `null`, when the output is not explicitly declared to be `.nullable()`.
 */
export class HaywireNullResponseError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    /**
     * Ids followed from the requested id to the failing binding, each as its dependent declared it.
     * Empty when not created by a request. Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: HaywireNullResponseError['outputId'],
        requestPath: HaywireNullResponseError['requestPath'] = []
    ) {
        super(
            `Null value returned for non-nullable provider: ${outputId.toString()}${requestedVia(requestPath)}`
        );
        this.name = 'HaywireNullResponseError';
        this.outputId = outputId;
        hideRequestPath(this, requestPath);
    }
}

/**
 * Thrown when the provider returns `undefined`, when the output is not explicitly declared to be `.undefinable()`.
 */
export class HaywireUndefinedResponseError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    /**
     * Ids followed from the requested id to the failing binding, each as its dependent declared it.
     * Empty when not created by a request. Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: HaywireUndefinedResponseError['outputId'],
        requestPath: HaywireUndefinedResponseError['requestPath'] = []
    ) {
        super(
            `Undefined value returned for non-undefinable provider: ${outputId.toString()}${requestedVia(requestPath)}`
        );
        this.name = 'HaywireUndefinedResponseError';
        this.outputId = outputId;
        hideRequestPath(this, requestPath);
    }
}

/**
 * Thrown when the provider returns an instance that is not an `instanceof` the declared output.
 */
export class HaywireInstanceOfResponseError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    public readonly value: unknown;
    /**
     * Ids followed from the requested id to the failing binding, each as its dependent declared it.
     * Empty when not created by a request. Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: GenericHaywireId,
        value: unknown,
        requestPath: HaywireInstanceOfResponseError['requestPath'] = []
    ) {
        super(
            `Value ${HaywireInstanceOfResponseError.#stringify(
                value
            )} returned by provider is not instance of class: ${outputId.toString()}${requestedVia(requestPath)}`
        );
        this.name = 'HaywireInstanceOfResponseError';
        this.outputId = outputId;
        this.value = value;
        hideRequestPath(this, requestPath);
    }

    /**
     * Describe the wrong value: its class, or its JSON. Never throws, like {@link describeValue}.
     *
     * @param value - value the provider returned
     * @returns class name, JSON, or the type when neither applies (e.g. a function, a BigInt or a circular object)
     */
    static #stringify(value: unknown): string {
        if (typeof value === 'object' && value !== null) {
            const construct = (value as { constructor?: { name?: string } }).constructor;
            // An anonymous class's name is empty: described as JSON instead
            const name = construct === Object ? '' : (construct?.name ?? '');
            if (name !== '') {
                return name;
            }
        }
        try {
            const json = JSON.stringify(value) as string | undefined;
            if (json !== undefined) {
                return json;
            }
        } catch {
            // Circular, or contains a BigInt
        }
        return typeof value;
    }
}

/**
 * Thrown when a `list('multi')` provider returns a value that is not an array
 * (or `null`/`undefined`, which are treated as a single element).
 */
export class HaywireListResponseError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    public readonly value: unknown;
    /**
     * Ids followed from the requested id to the failing binding, each as its dependent declared it.
     * Empty when not created by a request. Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: GenericHaywireId,
        value: unknown,
        requestPath: HaywireListResponseError['requestPath'] = []
    ) {
        super(
            `Non-array value returned by list provider: ${outputId.toString()}${requestedVia(requestPath)}`
        );
        this.name = 'HaywireListResponseError';
        this.outputId = outputId;
        this.value = value;
        hideRequestPath(this, requestPath);
    }
}

/**
 * Thrown when a provider throws (or its promise rejects). The thrown value is kept as the `cause`, unchanged.
 *
 * Errors thrown by Haywire itself (e.g. by a supplier the provider called) are not wrapped again.
 * Containers created with `unsafeRawProviderErrors` throw the provider's error as is instead.
 */
export class HaywireProviderError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    /**
     * Ids followed from the requested id to the failing binding, each as its dependent declared it.
     * Empty when not created by a request. Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: GenericHaywireId,
        cause: unknown,
        requestPath: HaywireProviderError['requestPath'] = []
    ) {
        super(
            `Provider for ${outputId.toString()} failed${requestedVia(requestPath)}: ${describeValue(cause)}`,
            { cause }
        );
        this.name = 'HaywireProviderError';
        this.outputId = outputId;
        hideRequestPath(this, requestPath);
    }
}

/**
 * Thrown when a sync supplier is called before a value it takes is there. Either an async eager value is still being
 * created, e.g. when an eager singleton's provider calls the supplier while the container preloads. Or the supplier leads
 * back to the value whose provider calls it, through a deferred dependency.
 *
 * Call the supplier after the provider has returned, or make it an async supplier, which waits for the value.
 */
export class HaywireNotCreatedYetError extends HaywireInstanceValidationError {
    public readonly outputId: GenericHaywireId;
    /**
     * Ids followed from the requested id to the missing value, each as its dependent declared it.
     * Not enumerable, see {@link hideRequestPath}.
     */
    declare public readonly requestPath: readonly GenericHaywireId[];
    public constructor(
        outputId: GenericHaywireId,
        requestPath: HaywireNotCreatedYetError['requestPath'] = []
    ) {
        super(
            `Sync supplier called before the value it needs was created: ${outputId.toString()}${requestedVia(requestPath)}`
        );
        this.name = 'HaywireNotCreatedYetError';
        this.outputId = outputId;
        hideRequestPath(this, requestPath);
    }
}

/**
 * Thrown when multiple providers fail to generate the required value.
 * These errors may have been thrown explicitly by the provider itself, or as part of other validations
 * that are `HaywireInstanceValidationError`.
 *
 * Will always contain >1 `causes`, which are never themselves `HaywireMultiError`s.
 */
export class HaywireMultiError extends HaywireInstanceValidationError {
    public readonly causes: unknown[];

    public constructor(errors: unknown[]) {
        // A value shared by several dependents (e.g. a singleton) fails once but reaches each of them,
        // so the same error is listed once.
        const causes = [
            ...new Set(
                errors.flatMap(err => (err instanceof HaywireMultiError ? err.causes : [err]))
            ),
        ];
        super(`Multiple errors: [${causes.map(cause => describeValue(cause)).join(', ')}]`, {
            cause: causes[0],
        });
        this.name = 'HaywireMultiError';
        this.causes = causes;
    }
}

/**
 * Throw the error of the one failure, or a {@link HaywireMultiError} of every failure.
 * Promises rejected with the same error (e.g. two dependencies on one failed singleton) are one failure.
 * Not exported from the package: it is not part of the error's API.
 *
 * @param settled - results of `Promise.allSettled()`
 * @throws {unknown} the failure, or a `HaywireMultiError` of every failure
 */
export const validateAllSettled: <T>(
    settled: PromiseSettledResult<T>[]
) => asserts settled is PromiseFulfilledResult<T>[] = settled => {
    const reasons = [
        ...new Set(
            settled
                .filter((settle): settle is PromiseRejectedResult => settle.status === 'rejected')
                .map(({ reason }) => reason as unknown)
        ),
    ];
    if (reasons.length > 0) {
        throw reasons.length === 1 ? reasons[0] : new HaywireMultiError(reasons);
    }
};
