import type { GenericBinding } from '#binding';
import { HaywireMultiError } from '#errors';

/**
 * A singleton a container created.
 */
export interface SingletonInstance {
    readonly binding: GenericBinding;
    readonly instance: unknown;
}

/**
 * Release a single instance with its binding's disposer, or with `Symbol.asyncDispose`/`Symbol.dispose` by default.
 *
 * @param binding - binding that created the instance
 * @param instance - instance to dispose
 */
const disposeInstance = async (binding: GenericBinding, instance: unknown): Promise<void> => {
    if (binding.disposer) {
        await binding.disposer(instance);
        return;
    }
    const disposable = instance as Partial<AsyncDisposable & Disposable>;
    const asyncDispose = disposable[Symbol.asyncDispose];
    const dispose = disposable[Symbol.dispose];
    if (typeof asyncDispose === 'function') {
        await asyncDispose.call(instance);
    } else if (typeof dispose === 'function') {
        dispose.call(instance);
    }
};

/**
 * Number bindings so that one always has a higher number than those it depends on, unless they depend on it too: all the
 * bindings of a cycle share a number.
 *
 * These are the graph's strongly connected components, in the order Tarjan's algorithm finishes them.
 *
 * @param bindings - bindings to start from
 * @param dependenciesOf - bindings that provide a binding's dependencies
 * @returns number of each binding reached
 */
const rankBindings = (
    bindings: Iterable<GenericBinding>,
    dependenciesOf: (binding: GenericBinding) => readonly GenericBinding[]
): ReadonlyMap<GenericBinding, number> => {
    const ranks = new Map<GenericBinding, number>();
    const visited = new Map<GenericBinding, number>();
    // Visited bindings with no rank yet, each reached from the ones before it
    const unranked: GenericBinding[] = [];
    let nextRank = 0;

    const visit = (binding: GenericBinding): number => {
        const index = visited.size;
        visited.set(binding, index);
        const position = unranked.length;
        unranked.push(binding);
        // The earliest visited binding this one leads back to
        let earliest = index;
        for (const dependency of dependenciesOf(binding)) {
            if (!ranks.has(dependency)) {
                earliest = Math.min(earliest, visited.get(dependency) ?? visit(dependency));
            }
        }
        if (earliest === index) {
            for (const member of unranked.splice(position)) {
                ranks.set(member, nextRank);
            }
            ++nextRank;
        }
        return earliest;
    };
    for (const binding of bindings) {
        if (!visited.has(binding)) {
            visit(binding);
        }
    }
    return ranks;
};

/**
 * Dispose singletons, each before every singleton its binding depends on, directly or through other bindings, suppliers
 * and deferred dependencies. In a cycle, the one created last goes first. The order of singletons that don't depend on
 * each other isn't promised.
 *
 * An instance that several bindings return, such as an alias of another singleton, is only disposed by default once, by
 * the last of them, and not at all when any of them declares a disposer (or `null`, as bindings of an instance made
 * outside the container do): that one decides.
 *
 * @param singletons - singletons in the order they were created
 * @param dependenciesOf - bindings that provide a binding's dependencies
 * @rejects {unknown} if any disposer fails, after attempting the rest (`HaywireMultiError` if several fail)
 */
export const disposeSingletons = async (
    singletons: readonly SingletonInstance[],
    dependenciesOf: (binding: GenericBinding) => readonly GenericBinding[]
): Promise<void> => {
    const ranks = rankBindings(
        singletons.map(({ binding }) => binding),
        dependenciesOf
    );
    // Sorting keeps the order of equals, so the last created stay first
    const ordered = singletons
        .toReversed()
        .toSorted((a, b) => ranks.get(b.binding)! - ranks.get(a.binding)!);

    const declaredInstances = new Set(
        ordered
            .filter(({ binding }) => binding.disposer !== undefined)
            .map(({ instance }) => instance)
    );
    const lastPositions = new Map(ordered.map(({ instance }, position) => [instance, position]));

    const errors: unknown[] = [];
    for (const [position, { binding, instance }] of ordered.entries()) {
        const isDisposed =
            binding.disposer === undefined
                ? !declaredInstances.has(instance) && lastPositions.get(instance) === position
                : binding.disposer !== null;
        if (isDisposed) {
            try {
                await disposeInstance(binding, instance);
            } catch (err) {
                errors.push(err);
            }
        }
    }
    if (errors.length > 0) {
        throw errors.length === 1 ? errors[0] : new HaywireMultiError(errors);
    }
};
