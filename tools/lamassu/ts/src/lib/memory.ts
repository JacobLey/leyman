import type { CompiledPolicy, CompiledResource } from '#internal/lib/analyze.js';
import type { RuntimeSources } from '#internal/lib/gate.js';
import type { Key } from '#internal/lib/verdict.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { columnsIdOf } from '#internal/lib/keys.js';

/**
 * One loader call, as the load log records it (SPEC.md, "Load log"): a viewer fact, a batch of a row fact's keys, or
 * a batch of rows by key. Keys are in the order the gate asked for them.
 */
export type LoadLogEntry =
    | { readonly fact: string }
    | { readonly resource: string; readonly fact: string; readonly keys: readonly Key[] }
    | { readonly resource: string; readonly keys: readonly Key[] };

/**
 * Everything an in-memory world holds: viewer fact values, and per resource its rows and each row fact's value by key.
 * A fact left out has no source; a key left out of a row fact is unanswered, which fails the gate closed.
 */
export interface MemoryWorld {
    readonly facts?: Readonly<Record<string, unknown>>;
    readonly resources?: Readonly<
        Record<
            string,
            {
                readonly rows?: readonly Readonly<Record<string, unknown>>[];
                readonly facts?: Readonly<
                    Record<string, readonly { readonly key: Key; readonly value: unknown }[]>
                >;
            }
        >
    >;
}

/**
 * Names a key of the world as the gate does, so a world may hold any encoding a loader may (a `bigint`, a `Date`).
 *
 * @param resource - the resource the key's columns are of
 * @param columns - the key's columns
 * @param record - the key, or a row holding it
 * @returns its id
 * @throws {LamassuUsageError} when a column holds neither null nor a value of its type
 */
const idIn = (resource: CompiledResource, columns: readonly string[], record: Key): string => {
    const id = columnsIdOf(resource, columns, record);
    if (id === undefined) {
        throw new LamassuUsageError(
            `The world has a row or key of ${resource.name} that doesn't hold ${columns.join(', ')}, each a value of its type`
        );
    }
    return id;
};

/**
 * Builds loaders over an in-memory world, recording every call: for tests, examples and the test vectors.
 *
 * @param policy - compiled policy, for each resource's key columns and each fact's key
 * @param world - the values
 * @returns the sources, and the log every loader call appends to
 */
export const createMemorySources = (
    policy: CompiledPolicy,
    world: MemoryWorld
): { readonly sources: RuntimeSources; readonly log: readonly LoadLogEntry[] } => {
    const log: LoadLogEntry[] = [];
    const facts = Object.fromEntries(
        Object.entries(world.facts ?? {}).map(([fact, value]) => {
            if (!policy.viewerFacts.has(fact)) {
                throw new LamassuUsageError(
                    `The world has viewer fact ${fact}, which the policy doesn't declare`
                );
            }
            return [
                fact,
                () => {
                    log.push({ fact });
                    return value;
                },
            ];
        })
    );
    const resources = Object.fromEntries(
        Object.entries(world.resources ?? {}).map(([name, resourceWorld]) => {
            const resource = policy.resources.get(name);
            if (resource === undefined) {
                throw new LamassuUsageError(
                    `The world has resource ${name}, which the policy doesn't declare`
                );
            }
            const keyColumns = resource.key;
            const rows = new Map(
                (resourceWorld.rows ?? []).map(row => [idIn(resource, keyColumns, row), row])
            );
            const rowFacts = Object.fromEntries(
                Object.entries(resourceWorld.facts ?? {}).map(([fact, entries]) => {
                    const declared = resource.rowFacts.get(fact);
                    if (declared === undefined) {
                        throw new LamassuUsageError(
                            `The world has fact ${name}.${fact}, which the policy doesn't declare`
                        );
                    }
                    const factKey = declared.key;
                    const values = new Map(
                        entries.map(entry => [idIn(resource, factKey, entry.key), entry.value])
                    );
                    return [
                        fact,
                        (keys: readonly Key[]) => {
                            log.push({ resource: name, fact, keys });
                            // A key the world leaves out is left out here too
                            return keys
                                .map(key => ({
                                    key,
                                    value: values.get(idIn(resource, factKey, key)),
                                }))
                                .filter(({ value }) => value !== undefined);
                        },
                    ];
                })
            );
            // A resource the world gives no rows has no load, so a world can leave a loader out
            return [
                name,
                resourceWorld.rows === undefined
                    ? { facts: rowFacts }
                    : {
                          load: (keys: readonly Key[]) => {
                              log.push({ resource: name, keys });
                              return keys.map(
                                  key => rows.get(idIn(resource, keyColumns, key)) ?? null
                              );
                          },
                          facts: rowFacts,
                      },
            ];
        })
    );
    return { sources: { facts, resources }, log };
};
