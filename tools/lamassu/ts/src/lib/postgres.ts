import type { PolicyTypes } from '#internal/lib/builder.js';
import type { PolicyDocument, RowFactDocument } from '#internal/lib/document.js';
import type { Policy, UntypedPolicy } from '#internal/lib/policy.js';
import type { Scope, ScopeFilter, ScopeTerm } from '#internal/lib/scope.js';
import { byCodeUnit } from '#internal/lib/document.js';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';
import { checkValue, parseValueType } from '#internal/lib/types.js';

/**
 * A table (or view) of the database: its name, and its schema when it isn't on the search path.
 */
export interface PostgresTable {
    readonly table: string;
    readonly schema?: string;
}

/**
 * Where a relational row fact is read from (SPEC.md, "Relational facts"): a table matched to the resource's rows on
 * the fact's key columns, and for a `keyAndSubject` fact on the subject too.
 */
export interface PostgresRelation extends PostgresTable {
    /**
     * For each of the fact's key columns, the relation's column holding it.
     */
    readonly key: Readonly<Record<string, string>>;
    /**
     * The relation's column holding the subject: required for a `keyAndSubject` fact, and only for one.
     */
    readonly subject?: string;
    /**
     * The relation's column holding the set's elements: required for a set fact, and only for one.
     */
    readonly element?: string;
    /**
     * For a record fact, the relation's column for each field. A field not listed is the column of the same name.
     */
    readonly fields?: Readonly<Record<string, string>>;
}

/**
 * Where a resource's rows are: its table, the column holding each of its columns (a column not listed is the column of
 * the same name), and the relation of each relational row fact its scopes read.
 *
 * @template Row - the resource's row type
 * @template Facts - the resource's row facts, by name
 */
export interface PostgresResource<
    Row = Readonly<Record<string, unknown>>,
    Facts = Readonly<Record<string, unknown>>,
> extends PostgresTable {
    readonly columns?: { readonly [Column in keyof Row]?: string };
    readonly facts?: { readonly [Fact in keyof Facts]?: PostgresRelation };
}

/**
 * Where each resource of a policy is in the database. Only the resources a translated scope reads need one.
 *
 * @template T - the policy's types
 */
export type PostgresBindings<T extends PolicyTypes = UntypedPolicy> = {
    readonly [R in keyof T['resources']]?: PostgresResource<
        T['resources'][R]['row'],
        T['resources'][R]['facts']
    >;
};

/**
 * A parameterized query or fragment. No value is cast: Postgres infers each parameter's type from the column it is
 * compared with.
 */
export interface PostgresQuery {
    /**
     * The SQL, with `$n` placeholders numbered in the order they appear.
     */
    readonly text: string;
    /**
     * The placeholders' values, in order.
     */
    readonly values: readonly unknown[];
    /**
     * The SQL around the placeholders, one more than `values`, as a tagged template splits it: for a query builder that
     * numbers its own parameters (Drizzle's `sql`, Kysely's), which can't re-split `text` on `$n` safely, since `$` is
     * a legal character in a Postgres identifier.
     */
    readonly strings: readonly string[];
}

/**
 * Fences a placeholder while a query is written: `\0<index of its value>\0`. A name can't hold a NUL (bindings refuse
 * one, and policy names are identifiers), so a fence can't occur in the SQL around it.
 */
const fence = '\0';

/**
 * Finishes a query written with fenced placeholders: numbers them in the order they appear, from `firstParameter`, and
 * orders their values to match.
 *
 * @param fenced - the SQL, each placeholder fenced around the index of its value
 * @param values - the values, by index
 * @param firstParameter - the first placeholder's number
 * @returns the query, frozen
 */
const finish = (fenced: string, values: readonly unknown[], firstParameter = 1): PostgresQuery => {
    // Split on the fences, the SQL and the indexes alternate: SQL, index, SQL, ..., SQL
    const parts = fenced.split(fence);
    const strings = parts.filter((_, index) => index % 2 === 0);
    const ordered = parts.filter((_, index) => index % 2 === 1).map(index => values[Number(index)]);
    return Object.freeze({
        text: strings
            .map((part, index) =>
                index < ordered.length ? `${part}$${firstParameter + index}` : part
            )
            .join(''),
        values: Object.freeze(ordered),
        strings: Object.freeze(strings),
    });
};

/**
 * How a test against the rows of a subquery that doesn't read the outer row is written: `in` as `x IN (SELECT ...)`,
 * `any` as `x = ANY(ARRAY(SELECT ...))`. The two select the same rows; Postgres plans them differently.
 */
export type PostgresShape = 'any' | 'in';

/**
 * Turns scopes into Postgres SQL. Each method selects the same rows: every row the gate allows, and exactly those when
 * the scope is `exact`.
 */
export interface PostgresTranslator {
    /**
     * The scope as a boolean expression over the resource's table, to put in a `WHERE` clause.
     *
     * `alias` is the table's alias in the query around it (`t` by default), a lowercase identifier. Placeholders are
     * numbered from `firstParameter` (1 by default), so the fragment can follow parameters of its own query.
     */
    readonly where: (
        scope: Scope,
        options?: {
            readonly alias?: string;
            readonly firstParameter?: number;
            readonly shape?: PostgresShape;
        }
    ) => PostgresQuery;
    /**
     * A page of candidate rows, every column under its policy name, in key order: one `SELECT` per branch of the
     * scope, merged by `UNION`, so each can use its own index. `after` holds the key of the last row of the page
     * before (other columns are ignored, so the row itself serves), or is `null` for the first page. Each key column
     * must hold a value of its type, as the gate reads it (SPEC.md section 13), and is passed as the value rules read:
     * a `bigint` as a number, a `Date` as its epoch milliseconds.
     */
    readonly page: (
        scope: Scope,
        options: {
            readonly limit: number;
            readonly after?: Readonly<Record<string, unknown>> | null;
            readonly order?: 'asc' | 'desc';
        }
    ) => PostgresQuery;
    /**
     * The number of rows in the scope, as the column `count` (a `bigint`).
     */
    readonly count: (scope: Scope) => PostgresQuery;
}

/**
 * Quotes an identifier, so any name is read as written.
 *
 * @param name - a table, schema or column name
 * @returns the name as a quoted identifier
 */
const quote = (name: string): string => `"${name.replaceAll('"', '""')}"`;

const tableOf = (binding: PostgresTable): string =>
    binding.schema === undefined
        ? quote(binding.table)
        : [binding.schema, binding.table].map(name => quote(name)).join('.');

const isName = (value: unknown): value is string =>
    typeof value === 'string' && value !== '' && !value.includes('\0');

const isRecordObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const joinSql = (parts: readonly string[], separator: string): string =>
    parts.length === 1 ? parts[0]! : ['(', parts.join(separator), ')'].join('');

const andSql = (parts: readonly string[]): string => {
    const kept = parts.filter(part => part !== 'TRUE');
    return kept.length === 0 ? 'TRUE' : joinSql(kept, ' AND ');
};

/**
 * Checks that a binding names a table, and a schema if any.
 *
 * @param at - where the binding is in the bindings, for the error
 * @param binding - what the bindings hold there
 * @throws {LamassuUsageError} when it doesn't
 */
const checkTable = (at: string, binding: unknown): void => {
    if (!isRecordObject(binding) || !isName(binding.table)) {
        throw new LamassuUsageError(`${at}.table must be a table name`);
    }
    if (binding.schema !== undefined && !isName(binding.schema)) {
        throw new LamassuUsageError(`${at}.schema must be a schema name`);
    }
};

/**
 * Checks a map from the policy's names to columns.
 *
 * @param at - where the map is in the bindings, for the error
 * @param names - the map, `undefined` when not given
 * @param allowed - the policy's names it may map
 * @param isComplete - whether it must map every allowed name
 * @throws {LamassuUsageError} when it maps a name not allowed, or to something other than a column name
 */
const checkColumns = (
    at: string,
    names: unknown,
    allowed: readonly string[],
    isComplete: boolean
): void => {
    if (names === undefined && !isComplete) {
        return;
    }
    if (!isRecordObject(names)) {
        throw new LamassuUsageError(`${at} must map names to columns`);
    }
    for (const [name, column] of Object.entries(names)) {
        if (!allowed.includes(name)) {
            throw new LamassuUsageError(`${at} names ${JSON.stringify(name)}, which it can't map`);
        }
        if (!isName(column)) {
            throw new LamassuUsageError(`${at}.${name} must be a column name`);
        }
    }
    const missing = isComplete ? allowed.find(name => !Object.hasOwn(names, name)) : undefined;
    if (missing !== undefined) {
        throw new LamassuUsageError(`${at} must name a column for ${JSON.stringify(missing)}`);
    }
};

/**
 * Checks a relational fact's relation: its key columns, and the subject and element columns exactly when the fact
 * uses them.
 *
 * @param at - where the relation is in the bindings, for the error
 * @param fact - the fact it is the relation of
 * @param binding - what the bindings hold for the fact
 * @throws {LamassuUsageError} when it doesn't fit the fact
 */
const checkRelation = (at: string, fact: RowFactDocument, binding: unknown): void => {
    if (fact.relation === undefined) {
        throw new LamassuUsageError(`${at} binds a fact that declares no relation`);
    }
    checkTable(at, binding);
    const relation = binding as PostgresRelation;
    checkColumns(`${at}.key`, relation.key, fact.key, true);
    const used = {
        subject: fact.relation === 'keyAndSubject',
        element: typeof fact.type === 'string' && fact.type.startsWith('set<'),
    };
    for (const [name, isUsed] of Object.entries(used) as ['element' | 'subject', boolean][]) {
        if (isUsed && !isName(relation[name])) {
            throw new LamassuUsageError(`${at}.${name} must be a column name`);
        }
        if (!isUsed && relation[name] !== undefined) {
            throw new LamassuUsageError(`${at}.${name} isn't read for this fact`);
        }
    }
    if (typeof fact.type === 'object') {
        checkColumns(`${at}.fields`, relation.fields, Object.keys(fact.type.fields), false);
    } else if (relation.fields !== undefined) {
        throw new LamassuUsageError(`${at}.fields isn't read for this fact`);
    }
};

/**
 * Checks bindings against a policy's document.
 *
 * @param document - the policy's document
 * @param bindings - where each resource is, as the caller gave it
 * @throws {LamassuUsageError} naming the first binding that doesn't fit the policy
 */
const checkBindings = (document: PolicyDocument, bindings: unknown): void => {
    if (!isRecordObject(bindings)) {
        throw new LamassuUsageError('bindings must map resources to their tables');
    }
    for (const [name, binding] of Object.entries(bindings)) {
        const resource = own(document.resources, name) as
            | PolicyDocument['resources'][string]
            | undefined;
        const at = `bindings.${name}`;
        if (resource === undefined) {
            throw new LamassuUsageError(`${at} binds a resource the policy doesn't have`);
        }
        checkTable(at, binding);
        const { columns, facts = {} } = binding as PostgresResource;
        checkColumns(`${at}.columns`, columns, Object.keys(resource.columns), false);
        if (!isRecordObject(facts)) {
            throw new LamassuUsageError(`${at}.facts must map row facts to their relations`);
        }
        for (const [factName, relation] of Object.entries(facts)) {
            const fact = resource.facts.find(item => item.name === factName);
            if (fact === undefined) {
                throw new LamassuUsageError(`${at}.facts binds a fact the resource doesn't have`);
            }
            checkRelation(`${at}.facts.${factName}`, fact, relation);
        }
    }
};

/**
 * Whether a `related` filter's `where` reads the row it is evaluated for, so its subquery is correlated.
 *
 * @param filter - the filter, which holds no `related`, `unrelated` or `visible`
 * @returns whether it holds a `column` term
 */
const isCorrelated = (filter: ScopeFilter): boolean => {
    if ('const' in filter) {
        return false;
    }
    if ('and' in filter || 'or' in filter) {
        return ('and' in filter ? filter.and : filter.or).some(part => isCorrelated(part));
    }
    if ('not' in filter) {
        return isCorrelated(filter.not);
    }
    const terms =
        'isNull' in filter ? [filter.isNull] : (Object.values(filter)[0] as readonly ScopeTerm[]);
    return terms.some(term => 'column' in term);
};

const comparisons: Readonly<Record<string, string>> = {
    eq: '=',
    ne: '<>',
    lt: '<',
    le: '<=',
    gt: '>',
    ge: '>=',
    intersects: '&&',
};

const aliasPattern = /^[_a-z][\d_a-z]*$/v;

/**
 * Reads the key a page starts after: each key column's value, checked against its type (SPEC.md section 13).
 *
 * @param resource - the resource paged
 * @param after - the key handed in, or a row holding it
 * @returns the key's values in key order, as rules read them
 * @throws {LamassuUsageError} naming the first key column that is missing or of another type
 */
const keyOf = (
    resource: PolicyDocument['resources'][string],
    after: unknown
): readonly unknown[] => {
    if (!isRecordObject(after)) {
        throw new LamassuUsageError(`after must hold the key: ${resource.key.join(', ')}`);
    }
    return resource.key.map(
        column =>
            checkValue(
                parseValueType(resource.columns[column]!),
                Object.hasOwn(after, column) ? after[column] : undefined,
                message => {
                    throw new LamassuUsageError(`after.${column} ${message}`);
                }
            ).value
    );
};

/**
 * Turns scopes of one policy into Postgres SQL (SPEC.md, "Scope"), with the meaning the gate gives them. SQL's
 * three-valued logic is the policy's, so a row is selected exactly when the scope holds for it.
 *
 * Columns are compared as Postgres compares them. A `timestamp` column holds epoch milliseconds as a `bigint` (a table
 * that stores `timestamptz` can expose them through a generated column or a view), and a set column is an array.
 *
 * @template T - the policy's types
 * @param policy - the policy whose gates derive the scopes
 * @param bindings - where each resource and relational fact the scopes read is in the database
 * @returns `where`, `page` and `count`, writing SQL for the policy's scopes
 * @throws {LamassuUsageError} when a binding names something the policy doesn't have, or misses a column it needs
 */
export const createPostgresTranslator = <T extends PolicyTypes>(
    policy: Policy<T>,
    bindings: PostgresBindings<T>
): PostgresTranslator => {
    const { document } = policy;
    checkBindings(document, bindings);

    /**
     * The policy's document of a resource a scope names.
     *
     * @param resource - the resource's name
     * @returns its document
     * @throws {LamassuUsageError} when the policy has no such resource
     */
    const documentOf = (resource: string): PolicyDocument['resources'][string] => {
        const found = own(document.resources, resource) as
            | PolicyDocument['resources'][string]
            | undefined;
        if (found === undefined) {
            throw new LamassuUsageError(`The policy has no resource ${JSON.stringify(resource)}`);
        }
        return found;
    };
    const bindingOf = (resource: string): PostgresResource => {
        const binding = own(bindings, resource) as PostgresResource | undefined;
        if (binding === undefined) {
            throw new LamassuUsageError(`bindings has no table for ${JSON.stringify(resource)}`);
        }
        return binding;
    };
    const columnOf = (resource: string, alias: string, column: string): string =>
        [
            alias,
            quote((own(bindingOf(resource).columns, column) as string | undefined) ?? column),
        ].join('.');

    /**
     * Writes one query, marking its placeholders for `finish` and numbering the aliases of its subqueries in order.
     *
     * @param scope - the scope the query selects
     * @param isArrayShape - whether a test against an uncorrelated subquery is written as `= ANY(ARRAY(...))`, or
     * else as `IN (...)`
     * @returns a writer of the scope's filter, and the values of its placeholders
     */
    const writeQuery = (
        scope: Scope,
        isArrayShape: boolean
    ): {
        readonly values: unknown[];
        readonly parameter: (value: unknown) => string;
        readonly where: (alias: string, branches?: readonly ScopeFilter[]) => string;
    } => {
        const values: unknown[] = [];
        let aliases = 0;
        const parameter = (value: unknown): string => {
            values.push(value);
            return [fence, values.length - 1, fence].join('');
        };
        const subqueryAlias = (alias: string): string => {
            aliases += 1;
            return `${alias}_${aliases}`;
        };
        const inSubquery = (left: string, select: string): string =>
            isArrayShape
                ? [left, ' = ANY(ARRAY(', select, '))'].join('')
                : [left, ' IN (', select, ')'].join('');

        interface Row {
            readonly resource: string;
            readonly alias: string;
        }
        interface RelatedRow {
            readonly relation: PostgresRelation;
            readonly alias: string;
        }

        const term = (row: Row, value: ScopeTerm, related: RelatedRow | null): string => {
            if ('column' in value) {
                return columnOf(row.resource, row.alias, value.column);
            }
            if ('value' in value) {
                return parameter(value.value);
            }
            // `field` and `element` only appear inside a `related` filter's `where`
            const { relation, alias } = related!;
            const column =
                'field' in value
                    ? ((own(relation.fields, value.field) as string | undefined) ?? value.field)
                    : relation.element!;
            return [alias, quote(column)].join('.');
        };

        /**
         * Writes a `related` or `unrelated` filter: a subquery on the fact's relation, matched to the row on the fact's
         * key columns, and on the subject for a `keyAndSubject` fact.
         *
         * @param row - the row's resource and alias
         * @param operands - the filter's fact and the `where` a related row must satisfy
         * @param operands.fact - the relational fact
         * @param operands.where - what a related row must satisfy
         * @param isRelated - whether some related row must satisfy `where` (`related`), or none may (`unrelated`)
         * @returns its SQL
         * @throws {LamassuUsageError} when the bindings have no relation for the fact
         */
        const relationSql = (
            row: Row,
            { fact, where }: { readonly fact: string; readonly where: ScopeFilter },
            isRelated: boolean
        ): string => {
            const relation = own(bindingOf(row.resource).facts, fact) as
                | PostgresRelation
                | undefined;
            if (relation === undefined) {
                throw new LamassuUsageError(
                    `bindings.${row.resource}.facts has no relation for ${JSON.stringify(fact)}`
                );
            }
            const { key } = documentOf(row.resource).facts.find(item => item.name === fact)!;
            const alias = subqueryAlias(row.alias);
            const from = [tableOf(relation), alias].join(' ');
            const conditions: string[] = [];
            if (relation.subject !== undefined) {
                conditions.push(
                    [alias, '.', quote(relation.subject), ' = ', parameter(scope.subject)].join('')
                );
            }
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- filters and relations recurse
            conditions.push(filterSql(row, where, { relation, alias }));
            const relationColumn = (column: string): string =>
                [alias, quote(relation.key[column]!)].join('.');
            if (isRelated && key.length === 1 && !isCorrelated(where)) {
                // Uncorrelated, so it can run once: the row's key column is among the related rows'
                const [column] = key as [string];
                const select = [
                    'SELECT',
                    relationColumn(column),
                    'FROM',
                    from,
                    'WHERE',
                    andSql(conditions),
                ];
                return inSubquery(columnOf(row.resource, row.alias, column), select.join(' '));
            }
            const match = key.map(column =>
                [relationColumn(column), columnOf(row.resource, row.alias, column)].join(' = ')
            );
            const select = ['SELECT 1 FROM', from, 'WHERE', andSql([...match, ...conditions])].join(
                ' '
            );
            return [isRelated ? 'EXISTS (' : 'NOT EXISTS (', select, ')'].join('');
        };

        /**
         * Writes a `visible` filter: the row's via columns hold the key of a target row the target view's filter
         * holds for.
         *
         * @param row - the row's resource and alias
         * @param visible - the filter's operands
         * @param visible.view - the target view, `resource.view`
         * @param visible.via - the row's columns holding the target's key
         * @param visible.where - the target view's filter
         * @returns its SQL
         */
        const visibleSql = (
            row: Row,
            visible: {
                readonly view: string;
                readonly via: readonly string[];
                readonly where: ScopeFilter;
            }
        ): string => {
            const [resource] = visible.view.split('.') as [string];
            const target = { resource, alias: subqueryAlias(row.alias) };
            const key = documentOf(resource).key.map(column =>
                columnOf(resource, target.alias, column)
            );
            const select = [
                'SELECT',
                key.join(', '),
                'FROM',
                [tableOf(bindingOf(resource)), target.alias].join(' '),
                'WHERE',
                // eslint-disable-next-line @typescript-eslint/no-use-before-define -- filters and delegations recurse
                filterSql(target, visible.where, null),
            ].join(' ');
            const via = visible.via.map(column => columnOf(row.resource, row.alias, column));
            return via.length === 1
                ? inSubquery(via[0]!, select)
                : [joinSql(via, ', '), ' IN (', select, ')'].join('');
        };

        const filterSql = (row: Row, filter: ScopeFilter, related: RelatedRow | null): string => {
            if ('const' in filter) {
                return filter.const ? 'TRUE' : 'FALSE';
            }
            if ('and' in filter || 'or' in filter) {
                const parts = ('and' in filter ? filter.and : filter.or).map(part =>
                    filterSql(row, part, related)
                );
                return joinSql(parts, 'and' in filter ? ' AND ' : ' OR ');
            }
            if ('not' in filter) {
                return ['NOT (', filterSql(row, filter.not, related), ')'].join('');
            }
            if ('isNull' in filter) {
                return [term(row, filter.isNull, related), 'IS NULL'].join(' ');
            }
            if ('related' in filter || 'unrelated' in filter) {
                return relationSql(
                    row,
                    'related' in filter ? filter.related : filter.unrelated,
                    'related' in filter
                );
            }
            if ('visible' in filter) {
                return visibleSql(row, filter.visible);
            }
            const [[op, [left, right]]] = Object.entries(filter) as [
                [string, readonly [ScopeTerm, ScopeTerm]],
            ];
            const sides = [term(row, left, related), term(row, right, related)] as const;
            return op === 'in'
                ? [sides[0], ' = ANY(', sides[1], ')'].join('')
                : [sides[0], comparisons[op]!, sides[1]].join(' ');
        };

        return {
            values,
            parameter,
            where: (alias, branches = scope.branches) => {
                const row = { resource: scope.resource, alias };
                const union =
                    branches.length === 0 ? 'FALSE' : filterSql(row, { or: branches }, null);
                return andSql([union, filterSql(row, scope.filter, null)]);
            },
        };
    };

    const resourceOf = (scope: Scope): PolicyDocument['resources'][string] => {
        const resource = documentOf(scope.resource);
        bindingOf(scope.resource);
        return resource;
    };

    return {
        where: (scope, options = {}) => {
            resourceOf(scope);
            const { alias = 't', firstParameter = 1, shape = 'in' } = options;
            if (!aliasPattern.test(alias)) {
                throw new LamassuUsageError('alias must be a lowercase identifier');
            }
            if (!Number.isSafeInteger(firstParameter) || firstParameter < 1) {
                throw new LamassuUsageError('firstParameter must be a positive integer');
            }
            const query = writeQuery(scope, shape === 'any');
            return finish(query.where(alias), query.values, firstParameter);
        },
        page: (scope, options) => {
            const resource = resourceOf(scope);
            const { limit, after = null, order = 'asc' } = options;
            if (!Number.isSafeInteger(limit) || limit < 1) {
                throw new LamassuUsageError('limit must be a positive integer');
            }
            const last = after === null ? null : keyOf(resource, after);
            const query = writeQuery(scope, false);
            const table = [tableOf(bindingOf(scope.resource)), 't'].join(' ');
            const columns = Object.keys(resource.columns)
                .toSorted(byCodeUnit)
                .map(column =>
                    [columnOf(scope.resource, 't', column), 'AS', quote(column)].join(' ')
                );
            const direction = order === 'asc' ? 'ASC' : 'DESC';
            const orderBy = (key: readonly string[]): string =>
                ['ORDER BY', key.map(column => [column, direction].join(' ')).join(', ')].join(' ');
            const ownKey = resource.key.map(column => columnOf(scope.resource, 't', column));
            const select = (branches: readonly ScopeFilter[]): string => {
                const conditions = [query.where('t', branches)];
                if (last !== null) {
                    conditions.push(
                        [
                            joinSql(ownKey, ', '),
                            order === 'asc' ? '>' : '<',
                            joinSql(
                                last.map(value => query.parameter(value)),
                                ', '
                            ),
                        ].join(' ')
                    );
                }
                return [
                    'SELECT',
                    columns.join(', '),
                    'FROM',
                    table,
                    'WHERE',
                    andSql(conditions),
                    orderBy(ownKey),
                    'LIMIT',
                    query.parameter(limit),
                ].join(' ');
            };
            if (scope.branches.length < 2) {
                return finish(select(scope.branches), query.values);
            }
            // One query per branch, each able to use its own index, merged in key order
            const union = scope.branches
                .map(branch => ['(', select([branch]), ')'].join(''))
                .join(' UNION ');
            const text = [
                ['SELECT * FROM (', union, ') AS t'].join(''),
                orderBy(resource.key.map(column => quote(column))),
                'LIMIT',
                query.parameter(limit),
            ].join(' ');
            return finish(text, query.values);
        },
        count: scope => {
            resourceOf(scope);
            const query = writeQuery(scope, true);
            const where = query.where('t');
            const text = [
                'SELECT count(*) AS "count" FROM',
                tableOf(bindingOf(scope.resource)),
                't WHERE',
                where,
            ];
            return finish(text.join(' '), query.values);
        },
    };
};
