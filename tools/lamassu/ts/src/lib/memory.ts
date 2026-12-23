import type { CompiledPolicy } from '#internal/lib/analyze.js';
import type { RuntimeSources } from '#internal/lib/gate.js';
import type { Key } from '#internal/lib/verdict.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';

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

const idOf = (columns: readonly string[], record: Key): string =>
    JSON.stringify(columns.map(column => own(record, column)));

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
                (resourceWorld.rows ?? []).map(row => [idOf(keyColumns, row), row])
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
                        entries.map(entry => [idOf(factKey, entry.key), entry.value])
                    );
                    return [
                        fact,
                        (keys: readonly Key[]) => {
                            log.push({ resource: name, fact, keys });
                            // A key the world leaves out is left out here too
                            return keys
                                .map(key => ({ key, value: values.get(idOf(factKey, key)) }))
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
                              return keys.map(key => rows.get(idOf(keyColumns, key)) ?? null);
                          },
                          facts: rowFacts,
                      },
            ];
        })
    );
    return { sources: { facts, resources }, log };
};
