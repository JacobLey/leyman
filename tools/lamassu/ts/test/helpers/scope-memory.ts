import type { PolicyDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Scope, ScopeFilter, ScopeTerm } from '#internal/lib/scope.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Where an in-memory scope reads relations and rows: the world's row facts, read as the relations they are declared
 * from, and its rows.
 */
export interface ScopeWorld {
    readonly policy: PolicyDocument;
    readonly world: MemoryWorld;
    /**
     * The principal's subject, `null` for none.
     */
    readonly subject: unknown;
}

const negate = (value: boolean | null): boolean | null => (value === null ? null : !value);

const toSet = (value: unknown): ReadonlySet<unknown> => new Set(value as readonly unknown[]);

/**
 * Kleene's `and` of three-valued values: false if any is, else unknown if any is, else true.
 *
 * @param values - true, false or null for unknown
 * @returns their conjunction
 */
const kleeneAnd = (values: readonly (boolean | null)[]): boolean | null => {
    const found = new Set(values);
    if (found.has(false)) {
        return false;
    }
    return found.has(null) ? null : true;
};

/**
 * Evaluates a scope filter over a row as SQL would, with three-valued logic (`null` for unknown), and `EXISTS` over
 * the relations the world's row facts stand for. The test of the derivation: it must hold for every row the gate
 * allows, and only those when the scope is exact.
 *
 * @param setting - the policy, world and subject
 * @param resource - the row's resource
 * @param filter - a scope's branch or filter, or part of one
 * @param row - the row it is evaluated for
 * @param related - the related row a `field` or `element` term reads, inside `related` and `unrelated`
 * @returns true, false or null
 */
export const evaluateFilter = (
    setting: ScopeWorld,
    resource: string,
    filter: ScopeFilter,
    row: Row,
    related: Row | null = null
): boolean | null => {
    if ('const' in filter) {
        return filter.const;
    }
    const recurse = (part: ScopeFilter): boolean | null =>
        evaluateFilter(setting, resource, part, row, related);
    if ('and' in filter) {
        return kleeneAnd(filter.and.map(part => recurse(part)));
    }
    if ('or' in filter) {
        // `a or b` is `not (not a and not b)`
        return negate(kleeneAnd(filter.or.map(part => negate(recurse(part)))));
    }
    if ('not' in filter) {
        return negate(recurse(filter.not));
    }
    const term = (value: ScopeTerm): unknown => {
        if ('column' in value) {
            return row[value.column];
        }
        if ('value' in value) {
            return value.value;
        }
        return 'field' in value ? related![value.field] : related!.element;
    };
    if ('isNull' in filter) {
        return term(filter.isNull) === null;
    }
    if ('related' in filter || 'unrelated' in filter) {
        const { fact, where } = 'related' in filter ? filter.related : filter.unrelated;
        const declared = setting.policy.resources[resource]!.facts.find(
            item => item.name === fact
        )!;
        const key = declared.key.map(column => row[column]);
        let rows: Row[] = [];
        if (
            !key.includes(null) &&
            !(declared.relation === 'keyAndSubject' && setting.subject === null)
        ) {
            const entry = setting.world.resources?.[resource]?.facts?.[fact]?.find(candidate =>
                declared.key.every(column => candidate.key[column] === row[column])
            );
            const value = entry?.value;
            if (Array.isArray(value)) {
                rows = (value as readonly unknown[]).map(element => ({ element }));
            } else if (value === true) {
                rows = [{}];
            } else if (typeof value === 'object' && value !== null) {
                rows = [value as Row];
            }
        }
        const isAny = rows.some(
            candidate => evaluateFilter(setting, resource, where, row, candidate) === true
        );
        return 'related' in filter ? isAny : !isAny;
    }
    if ('visible' in filter) {
        const { view, via, where } = filter.visible;
        const [target] = view.split('.') as [string, string];
        const values = via.map(column => row[column]);
        if (values.includes(null)) {
            return null;
        }
        const targetKey = setting.policy.resources[target]!.key;
        const found = (setting.world.resources?.[target]?.rows ?? []).find(candidate =>
            targetKey.every((column, index) => candidate[column] === values[index])
        );
        return found !== undefined && evaluateFilter(setting, target, where, found) === true;
    }
    const [op, [left, right]] = Object.entries(filter)[0] as [string, [ScopeTerm, ScopeTerm]];
    const a = term(left);
    const b = term(right);
    if (a === null || b === null || a === undefined || b === undefined) {
        // SQL: `x = ANY('{}')` is false even for a null x; `&&` is null for a null side
        return op === 'in' && b !== null && b !== undefined && (b as unknown[]).length === 0
            ? false
            : null;
    }
    switch (op) {
        case 'in': {
            return toSet(b).has(a);
        }
        case 'intersects': {
            const other = toSet(b);
            return (a as unknown[]).some(item => other.has(item));
        }
        case 'eq': {
            return a === b;
        }
        case 'ne': {
            return a !== b;
        }
        case 'lt': {
            return (a as number) < (b as number);
        }
        case 'le': {
            return (a as number) <= (b as number);
        }
        case 'gt': {
            return (a as number) > (b as number);
        }
        default: {
            return (a as number) >= (b as number);
        }
    }
};

/**
 * Whether a row is in a scope: some branch holds, and the filter.
 *
 * @param setting - the policy, world and subject
 * @param scope - a scope derived by the gate
 * @param row - a row of its resource
 * @returns whether the scope is true for it
 */
export const isInScope = (setting: ScopeWorld, scope: Scope, row: Row): boolean =>
    scope.branches.some(branch => evaluateFilter(setting, scope.resource, branch, row) === true) &&
    evaluateFilter(setting, scope.resource, scope.filter, row) === true;
