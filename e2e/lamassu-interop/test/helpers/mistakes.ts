import type { FactType, PolicyDocument, Row, World } from '@leyman/lamassu-random-policies';
import type { Random } from '@leyman/seeded-random';
import type { MemoryWorld } from 'lamassu/testing';

/**
 * What goes wrong in an app, put into policies and worlds that are drawn right, as both implementations must refuse the
 * same documents, at the same place, and fail the same calls.
 */

type Container = Record<string, unknown>;

const containersIn = (value: unknown): Container[] =>
    typeof value === 'object' && value !== null
        ? [value as Container, ...Object.values(value).flatMap(inner => containersIn(inner))]
        : [];

/**
 * Breaks a policy in one place: drops, renames or replaces a member, or copies one part over another.
 *
 * @param random - decides where and how
 * @param document - a valid policy
 * @returns a copy with the change, which may still be a valid policy
 */
export const withMistake = (random: Random, document: PolicyDocument): PolicyDocument => {
    const broken = structuredClone(document);
    const containers = containersIn(broken).filter(container => Object.keys(container).length > 0);
    const container = random.pick(containers);
    const member = random.pick(Object.keys(container));
    const other = random.pick(containers);
    random.pick([
        () => {
            Reflect.deleteProperty(container, member);
        },
        () => {
            container[member] = random.pick([null, 1, 1.5, 'x', '', true, [], {}]);
        },
        () => {
            container.unknown = container[member];
        },
        () => {
            container[member] = structuredClone(other[random.pick(Object.keys(other))]);
        },
    ])();
    // A deleted item leaves a hole in an array, which JSON has as null
    // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is deliberate: the policy is what the file will hold
    return JSON.parse(JSON.stringify(broken)) as PolicyDocument;
};

const wrongValues = [null, 1.5, 'x', true, [], {}, 2 ** 53, ['a', 1], 1e300];

/**
 * Replaces a value, or fields of a record, by one that may be of another type.
 *
 * @param random - decides which
 * @param wrong - how often, out of 100
 * @param value - a column's or a fact's
 * @param type - what the policy declares it as
 * @returns the value, or another
 */
export const spoiled = (random: Random, wrong: number, value: unknown, type: FactType): unknown => {
    if (typeof type === 'object' && value !== null) {
        return Object.fromEntries(
            Object.entries(value as Row).map(([field, inner]) => [
                field,
                random.chance(wrong) ? random.pick(wrongValues) : inner,
            ])
        );
    }
    return random.chance(wrong) ? random.pick(wrongValues) : value;
};

/**
 * Makes a world as an app may: with a source missing now and then, keys a loader leaves out, and values of other types.
 * The keys stay right, as `memorySources` takes no world without.
 *
 * @param random - decides what
 * @param world - a whole one
 * @param options - what it is for
 * @param options.policy - the policy it was drawn for
 * @param options.wrong - how often a value may be of another type, out of 100
 * @returns what is left
 */
export const spoiledWorld = (
    random: Random,
    world: World,
    { policy, wrong }: { readonly policy: PolicyDocument; readonly wrong: number }
): MemoryWorld => {
    const unanswered = random.chance(25) ? 20 : 0;
    const some = <T>(sources: readonly (readonly [string, T])[]): Readonly<Record<string, T>> =>
        Object.fromEntries(random.some(sources, 97));
    return {
        facts: some(
            policy.facts.map(({ name, type }) => [
                name,
                spoiled(random, wrong, world.facts[name], type),
            ])
        ),
        resources: Object.fromEntries(
            Object.entries(policy.resources).map(([name, { key, columns, facts }]) => {
                const drawn = world.resources[name]!;
                const rows = drawn.rows.map(row =>
                    Object.fromEntries(
                        Object.entries(row).map(([column, value]) => [
                            column,
                            key.includes(column)
                                ? value
                                : spoiled(random, wrong, value, columns[column]!),
                        ])
                    )
                );
                const answers = facts.map(fact => {
                    const asked = new Set(
                        drawn.rows.map(row => JSON.stringify(fact.key.map(column => row[column])))
                    );
                    return [
                        fact.name,
                        drawn.facts[fact.name]!.filter(answer => {
                            const id = JSON.stringify(fact.key.map(column => answer.key[column]));
                            // Few of the keys that only a new or changed row has
                            return random.chance(asked.has(id) ? 100 - unanswered : 20);
                        }).map(answer => ({
                            key: answer.key,
                            value: spoiled(random, wrong, answer.value, fact.type),
                        })),
                    ] as const;
                });
                return [name, { facts: some(answers), ...(random.chance(95) && { rows }) }];
            })
        ),
    };
};
