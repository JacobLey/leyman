import type {
    CodeDocument,
    Condition,
    FactRelation,
    Operand,
    PolicyDocument,
    ResourceDocument,
    RuleDocument,
} from '#internal/lib/document.js';
import type { RuntimeValue, TypeInfo } from '#internal/lib/types.js';
import { byCodeUnit, sortedEntries } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';
import { parseFactType, parseValueType, typeName } from '#internal/lib/types.js';

/**
 * What a rule does when it holds: an allow rule grants, a deny rule overrides every grant, and a near rule grants a
 * service acting on behalf of the subject instead of the allow rules.
 */
export type RuleKind = 'allow' | 'deny' | 'near';

/**
 * A code rule's implementation: a pure, synchronous function of the columns and facts it declares.
 */
export type CodeImplementation = (
    row: Readonly<Record<string, unknown>>,
    facts: Readonly<Record<string, unknown>>,
    context: { readonly now: number; readonly subject: number | string | null }
) => boolean;

/**
 * Code rule implementations, by resource, then by name.
 */
export type CodeImplementations = Readonly<
    Record<string, Readonly<Record<string, CodeImplementation>>>
>;

/**
 * Where a rule reads a value from, with names resolved to the resource's tiers.
 */
export type Arg =
    | { readonly from: 'column'; readonly column: string }
    | { readonly from: 'fact'; readonly tier: number; readonly field: string | null }
    | { readonly from: 'literal'; readonly value: RuntimeValue }
    | { readonly from: 'now' }
    | { readonly from: 'subject' };

/**
 * A compiled code rule.
 */
export interface CompiledCode {
    readonly resource: string;
    readonly name: string;
    readonly columns: readonly string[];
    /**
     * Each declared fact, with the tier it loads in.
     */
    readonly facts: readonly { readonly name: string; readonly tier: number }[];
    readonly implementation: CodeImplementation;
}

/**
 * A compiled condition.
 */
export type Node =
    | { readonly op: 'and' | 'or'; readonly parts: readonly Node[] }
    | {
          readonly op: 'cmp';
          readonly cmp: 'eq' | 'ge' | 'gt' | 'le' | 'lt' | 'ne';
          readonly left: Arg;
          readonly right: Arg;
      }
    | { readonly op: 'code'; readonly code: CompiledCode }
    | { readonly op: 'const'; readonly value: boolean }
    | { readonly op: 'in'; readonly element: Arg; readonly set: Arg }
    | { readonly op: 'intersects'; readonly left: Arg; readonly right: Arg }
    | { readonly op: 'isNull'; readonly arg: Arg }
    | { readonly op: 'not'; readonly part: Node }
    | { readonly op: 'visible'; readonly tier: number };

/**
 * One entry of a resource's tier list: the fact loaded in that tier, and whether a deny rule reads it (SPEC.md,
 * "Tiers": within each kind, entries no deny rule reads come first).
 */
export type TierEntry = { readonly readByDeny: boolean } & (
    | {
          readonly kind: 'row';
          readonly name: string;
          readonly key: readonly string[];
          readonly type: TypeInfo;
          readonly relation: FactRelation | null;
      }
    | { readonly kind: 'viewer'; readonly name: string; readonly type: TypeInfo }
    | {
          readonly kind: 'visible';
          /**
           * `visible(document.body, via folderId)`, as load logs and verdicts name it.
           */
          readonly name: string;
          readonly resource: string;
          readonly view: string;
          readonly via: readonly string[];
          /**
           * Another view of the same row: the row at hand is the target, so nothing is loaded.
           */
          readonly self: boolean;
      }
);

/**
 * A compiled rule.
 */
export interface CompiledRule {
    readonly kind: RuleKind;
    readonly name: string;
    readonly reason: string | null;
    readonly condition: Node;
    /**
     * Tiers of the facts it reads, ascending.
     */
    readonly tiers: readonly number[];
    /**
     * The highest of `tiers`, or 0.
     */
    readonly tier: number;
    /**
     * Columns it reads, including the key columns of the facts it reads and the columns it delegates through.
     */
    readonly columns: ReadonlySet<string>;
    /**
     * Gives the same answer on a stale copy of the row as on the row itself (SPEC.md, "Copies").
     */
    readonly copySafe: boolean;
    readonly code: boolean;
}

/**
 * A compiled view.
 */
export interface CompiledView {
    readonly resource: string;
    readonly name: string;
    readonly id: string;
    readonly columns: readonly string[];
    readonly allow: readonly CompiledRule[];
    readonly deny: readonly CompiledRule[];
    readonly near: readonly CompiledRule[];
}

/**
 * A row fact as compiled: its key columns, type, and the relation it is read from, if any.
 */
export interface RowFactInfo {
    readonly key: readonly string[];
    readonly type: TypeInfo;
    readonly relation: FactRelation | null;
}

/**
 * Whether a fact of this type can be read from a relation (SPEC.md, "Relational facts"): a set (the elements of the
 * matching rows), a nullable record (the one matching row, or null) or a boolean (whether a row matches). Each has an
 * absent value, for a key that matches no row.
 *
 * @param type - the fact's type
 * @returns whether it may declare a relation
 */
export const isRelational = (type: TypeInfo): boolean =>
    type.kind === 'record'
        ? type.nullable
        : !type.nullable && (type.kind === 'set' || type.scalar === 'boolean');

/**
 * A compiled resource.
 */
export interface CompiledResource {
    readonly name: string;
    readonly key: readonly string[];
    readonly columns: ReadonlyMap<string, TypeInfo>;
    /**
     * Includes the key columns.
     */
    readonly immutable: ReadonlySet<string>;
    readonly rowFacts: ReadonlyMap<string, RowFactInfo>;
    readonly code: ReadonlyMap<string, CompiledCode>;
    /**
     * Tier `i` loads `tiers[i - 1]`.
     */
    readonly tiers: readonly TierEntry[];
    readonly views: ReadonlyMap<string, CompiledView>;
}

/**
 * What a gate must be given a source for: everything a deny rule reads.
 */
export interface RequiredSources {
    readonly viewerFacts: readonly string[];
    readonly rowFacts: ReadonlyMap<string, readonly string[]>;
    /**
     * Resources whose loader a deny rule needs, to evaluate a `visible` delegation.
     */
    readonly loaders: readonly string[];
}

/**
 * A policy, checked and compiled.
 */
export interface CompiledPolicy {
    readonly document: PolicyDocument;
    readonly subject: 'integer' | 'string';
    readonly viewerFacts: ReadonlyMap<string, TypeInfo>;
    readonly resources: ReadonlyMap<string, CompiledResource>;
    readonly required: RequiredSources;
    /**
     * Longest chain of `visible` delegations.
     */
    readonly delegationDepth: number;
    readonly delegations: readonly { readonly from: string; readonly to: string }[];
}

const fail = (path: string, message: string): never => {
    throw new LamassuPolicyError('meaning', path, message);
};

interface ArgType {
    readonly type: TypeInfo;
    /**
     * A number literal, which compares with integers and timestamps alike.
     */
    readonly numberLiteral: boolean;
    /**
     * `[]`, which is a set of any element type.
     */
    readonly emptySet: boolean;
}

const plain = (type: TypeInfo): ArgType => ({
    type,
    numberLiteral: false,
    emptySet: false,
});

const literalScalar = (literal: unknown): 'boolean' | 'integer' | 'string' => {
    if (typeof literal === 'string') {
        return 'string';
    }
    return typeof literal === 'boolean' ? 'boolean' : 'integer';
};

const literalType = (value: Operand & { readonly literal: unknown }): ArgType => {
    const { literal } = value;
    const isNumber = typeof literal === 'number';
    if (Array.isArray(literal)) {
        const element = typeof literal[0] === 'number' ? 'integer' : 'string';
        return {
            type: { element, kind: 'set', nullable: false },
            numberLiteral: isNumber,
            emptySet: literal.length === 0,
        };
    }
    return {
        type: { kind: 'scalar', scalar: literalScalar(literal), nullable: false },
        numberLiteral: isNumber,
        emptySet: false,
    };
};

const literalValue = (literal: Operand & { readonly literal: unknown }): RuntimeValue =>
    Array.isArray(literal.literal)
        ? new Set(literal.literal as readonly (number | string)[])
        : (literal.literal as boolean | number | string);

/**
 * Whether two scalar operands can be compared for equality.
 *
 * @param left - left operand
 * @param right - right operand
 * @returns the shared scalar type, or `null` when they don't compare
 */
const sharedScalar = (left: ArgType, right: ArgType): string | null => {
    if (left.type.kind !== 'scalar' || right.type.kind !== 'scalar') {
        return null;
    }
    // A number literal is an integer, and compares with timestamps too
    if (
        (left.numberLiteral && right.type.scalar === 'timestamp') ||
        (right.numberLiteral && left.type.scalar === 'timestamp')
    ) {
        return 'timestamp';
    }
    return left.type.scalar === right.type.scalar ? left.type.scalar : null;
};

const describeArg = (arg: ArgType): string => (arg.emptySet ? 'an empty set' : typeName(arg.type));

interface Scope {
    readonly doc: PolicyDocument;
    readonly viewerFacts: ReadonlyMap<string, TypeInfo>;
    readonly resourceName: string;
    readonly resource: CompiledResourceDraft;
}

interface CompiledResourceDraft {
    readonly name: string;
    readonly doc: ResourceDocument;
    readonly key: readonly string[];
    readonly columns: ReadonlyMap<string, TypeInfo>;
    readonly immutable: ReadonlySet<string>;
    readonly rowFacts: ReadonlyMap<string, RowFactInfo>;
    readonly codeDocs: ReadonlyMap<string, CodeDocument>;
}

const visibleName = (view: string, via: readonly string[]): string =>
    `visible(${view}, via ${via.join(', ')})`;

/**
 * Collects the facts and delegations a condition reads, checking each name exists.
 *
 * @param scope - the resource being compiled
 * @param condition - the condition to walk
 * @param path - its JSON pointer
 * @param out - facts and delegations found, by name
 */
const collect = (
    scope: Scope,
    condition: Condition,
    path: string,
    out: Map<string, string | Condition>
): void => {
    const operand = (value: Operand, at: string): void => {
        if ('column' in value) {
            if (!scope.resource.columns.has(value.column)) {
                fail(`${at}/column`, `${scope.resourceName} has no column "${value.column}"`);
            }
        } else if ('fact' in value) {
            if (!scope.viewerFacts.has(value.fact) && !scope.resource.rowFacts.has(value.fact)) {
                fail(`${at}/fact`, `${scope.resourceName} has no fact "${value.fact}"`);
            }
            out.set(value.fact, value.fact);
        }
    };
    if ('and' in condition || 'or' in condition) {
        const parts = 'and' in condition ? condition.and : condition.or;
        const op = 'and' in condition ? 'and' : 'or';
        for (const [index, part] of parts.entries()) {
            collect(scope, part, `${path}/${op}/${index}`, out);
        }
    } else if ('not' in condition) {
        collect(scope, condition.not, `${path}/not`, out);
    } else if ('isNull' in condition) {
        operand(condition.isNull, `${path}/isNull`);
    } else if ('visible' in condition) {
        const { view, via } = condition.visible;
        // The shape check holds view ids to `resource.view`
        const [resource, viewName] = view.split('.') as [string, string];
        const target = Object.hasOwn(scope.doc.resources, resource)
            ? scope.doc.resources[resource]
            : undefined;
        if (target === undefined) {
            fail(`${path}/visible/view`, `no resource "${resource}"`);
            return;
        }
        if (!Object.hasOwn(target.views, viewName)) {
            fail(`${path}/visible/view`, `${resource} has no view "${viewName}"`);
        }
        for (const [index, column] of via.entries()) {
            if (!scope.resource.columns.has(column)) {
                fail(
                    `${path}/visible/via/${index}`,
                    `${scope.resourceName} has no column "${column}"`
                );
            }
        }
        if (via.length !== target.key.length) {
            fail(
                `${path}/visible/via`,
                `names ${via.length} column${via.length === 1 ? '' : 's'}, but ${resource}'s key has ${target.key.length}`
            );
        }
        for (const [index, column] of via.entries()) {
            // Every via column exists (checked above), and key columns are scalars that aren't nullable
            const viaType = scope.resource.columns.get(column)!;
            const keyColumn = target.key[index]!;
            const keyType = parseValueType(target.columns[keyColumn]!);
            if (typeName({ ...viaType, nullable: false }) !== typeName(keyType)) {
                fail(
                    `${path}/visible/via/${index}`,
                    `${column} must have the type of ${resource}.${keyColumn}`
                );
            }
        }
        out.set(visibleName(view, via), condition);
    } else if ('code' in condition) {
        const code = scope.resource.codeDocs.get(condition.code);
        if (code === undefined) {
            fail(`${path}/code`, `${scope.resourceName} has no code rule "${condition.code}"`);
            return;
        }
        for (const fact of code.facts) {
            out.set(fact, fact);
        }
    } else if (!('const' in condition)) {
        const [op, pair] = Object.entries(condition)[0]!;
        operand(pair[0], `${path}/${op}/0`);
        operand(pair[1], `${path}/${op}/1`);
    }
};

const rejectRecord = (arg: ArgType, at: string): void => {
    if (arg.type.kind === 'record') {
        fail(at, 'a record can only be tested with isNull; read one of its fields instead');
    }
};

const compileOperand = (
    scope: Scope,
    tierOf: ReadonlyMap<string, number>,
    value: Operand,
    at: string
): { arg: Arg; type: ArgType } => {
    if ('column' in value) {
        return {
            arg: { from: 'column', column: value.column },
            type: plain(scope.resource.columns.get(value.column)!),
        };
    }
    if ('fact' in value) {
        const factType =
            scope.viewerFacts.get(value.fact) ?? scope.resource.rowFacts.get(value.fact)!.type;
        if (value.field === undefined) {
            return {
                arg: { from: 'fact', tier: tierOf.get(value.fact)!, field: null },
                type: plain(factType),
            };
        }
        if (factType.kind !== 'record') {
            return fail(`${at}/field`, `fact ${value.fact} is ${typeName(factType)}, not a record`);
        }
        const fieldType = factType.fields.get(value.field);
        if (fieldType === undefined) {
            return fail(`${at}/field`, `fact ${value.fact} has no field "${value.field}"`);
        }
        return {
            arg: { from: 'fact', tier: tierOf.get(value.fact)!, field: value.field },
            // A null record has every field null
            type: plain({ ...fieldType, nullable: fieldType.nullable || factType.nullable }),
        };
    }
    if ('context' in value) {
        return value.context === 'now'
            ? {
                  arg: { from: 'now' },
                  type: plain({ kind: 'scalar', scalar: 'timestamp', nullable: false }),
              }
            : {
                  arg: { from: 'subject' },
                  // An unbounded service has no subject
                  type: plain({ kind: 'scalar', scalar: scope.doc.subject, nullable: true }),
              };
    }
    return { arg: { from: 'literal', value: literalValue(value) }, type: literalType(value) };
};

const equalityOps: ReadonlySet<string> = new Set(['eq', 'ne']);

/**
 * Compiles a condition, type-checking every comparison.
 *
 * @param scope - the resource being compiled
 * @param tierOf - tier of each fact or delegation, by name
 * @param code - the resource's compiled code rules
 * @param condition - the condition to compile
 * @param path - its JSON pointer
 * @returns the compiled condition
 */
const compileCondition = (
    scope: Scope,
    tierOf: ReadonlyMap<string, number>,
    code: ReadonlyMap<string, CompiledCode>,
    condition: Condition,
    path: string
): Node => {
    if ('and' in condition || 'or' in condition) {
        const op = 'and' in condition ? 'and' : 'or';
        const parts = 'and' in condition ? condition.and : condition.or;
        return {
            op,
            parts: parts.map((part, index) =>
                compileCondition(scope, tierOf, code, part, `${path}/${op}/${index}`)
            ),
        };
    }
    if ('not' in condition) {
        return {
            op: 'not',
            part: compileCondition(scope, tierOf, code, condition.not, `${path}/not`),
        };
    }
    if ('const' in condition) {
        return { op: 'const', value: condition.const };
    }
    if ('isNull' in condition) {
        const { arg, type } = compileOperand(scope, tierOf, condition.isNull, `${path}/isNull`);
        if (!type.type.nullable) {
            fail(`${path}/isNull`, `is ${describeArg(type)}, which can't be null`);
        }
        return { op: 'isNull', arg };
    }
    if ('visible' in condition) {
        return {
            op: 'visible',
            tier: tierOf.get(visibleName(condition.visible.view, condition.visible.via))!,
        };
    }
    if ('code' in condition) {
        return { op: 'code', code: code.get(condition.code)! };
    }
    const [op, pair] = Object.entries(condition)[0] as [
        'eq' | 'ge' | 'gt' | 'in' | 'intersects' | 'le' | 'lt' | 'ne',
        readonly [Operand, Operand],
    ];
    const at = `${path}/${op}`;
    const left = compileOperand(scope, tierOf, pair[0], `${at}/0`);
    const right = compileOperand(scope, tierOf, pair[1], `${at}/1`);
    rejectRecord(left.type, `${at}/0`);
    rejectRecord(right.type, `${at}/1`);
    if (op === 'in') {
        if (left.type.type.kind !== 'scalar' || right.type.type.kind !== 'set') {
            return fail(
                at,
                `tests a scalar in a set, not ${describeArg(left.type)} in ${describeArg(right.type)}`
            );
        }
        const element = left.type.numberLiteral ? 'integer' : left.type.type.scalar;
        return right.type.emptySet || element === right.type.type.element
            ? { op: 'in', element: left.arg, set: right.arg }
            : fail(at, `tests ${describeArg(left.type)} in ${describeArg(right.type)}`);
    }
    if (op === 'intersects') {
        if (left.type.type.kind !== 'set' || right.type.type.kind !== 'set') {
            return fail(
                at,
                `intersects two sets, not ${describeArg(left.type)} and ${describeArg(right.type)}`
            );
        }
        if (
            !left.type.emptySet &&
            !right.type.emptySet &&
            left.type.type.element !== right.type.type.element
        ) {
            return fail(at, `intersects ${describeArg(left.type)} with ${describeArg(right.type)}`);
        }
        return { op: 'intersects', left: left.arg, right: right.arg };
    }
    const shared = sharedScalar(left.type, right.type);
    if (equalityOps.has(op)) {
        return shared === null
            ? fail(at, `compares ${describeArg(left.type)} with ${describeArg(right.type)}`)
            : { op: 'cmp', cmp: op, left: left.arg, right: right.arg };
    }
    if (shared !== 'integer' && shared !== 'timestamp') {
        return fail(
            at,
            `orders only integers or timestamps, not ${describeArg(left.type)} and ${describeArg(right.type)}`
        );
    }
    return { op: 'cmp', cmp: op, left: left.arg, right: right.arg };
};

/**
 * The columns a condition reads directly (not through facts).
 *
 * @param node - compiled condition
 * @param out - columns found
 */
const directColumns = (node: Node, out: Set<string>): void => {
    const arg = (value: Arg): void => {
        if (value.from === 'column') {
            out.add(value.column);
        }
    };
    switch (node.op) {
        case 'and':
        case 'or': {
            for (const part of node.parts) {
                directColumns(part, out);
            }
            break;
        }
        case 'not': {
            directColumns(node.part, out);
            break;
        }
        case 'cmp':
        case 'intersects': {
            arg(node.left);
            arg(node.right);
            break;
        }
        case 'in': {
            arg(node.element);
            arg(node.set);
            break;
        }
        case 'isNull': {
            arg(node.arg);
            break;
        }
        case 'code': {
            for (const column of node.code.columns) {
                out.add(column);
            }
            break;
        }
        case 'const':
        case 'visible': {
            break;
        }
        // No default
    }
};

const tierColumns = (entry: TierEntry): readonly string[] => {
    if (entry.kind === 'row') {
        return entry.key;
    }
    return entry.kind === 'visible' ? entry.via : [];
};

const hasCode = (node: Node): boolean =>
    node.op === 'code' ||
    ((node.op === 'and' || node.op === 'or') && node.parts.some(part => hasCode(part))) ||
    (node.op === 'not' && hasCode(node.part));

const checkNames = (
    items: readonly { readonly name: string }[],
    path: string,
    what: string
): void => {
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
        if (seen.has(item.name)) {
            fail(`${path}/${index}/name`, `${what} "${item.name}" is declared twice`);
        }
        seen.add(item.name);
    }
};

/**
 * Checks the parts of a resource that rules don't touch: key, columns, facts and code declarations.
 *
 * @param name - the resource's key in the document's `resources`
 * @param doc - the resource's declaration
 * @param viewerFacts - the policy's viewer facts
 * @returns the resource, ready for its rules to compile
 */
const draftResource = (
    name: string,
    doc: ResourceDocument,
    viewerFacts: ReadonlyMap<string, TypeInfo>
): CompiledResourceDraft => {
    const path = `/resources/${name}`;
    const columns = new Map(
        Object.entries(doc.columns).map(([column, type]) => [column, parseValueType(type)])
    );
    if (columns.has('views')) {
        fail(
            `${path}/columns/views`,
            'the column name "views" is reserved for the optional views of gated rows'
        );
    }
    const column = (value: string, at: string): TypeInfo =>
        columns.get(value) ?? fail(at, `${name} has no column "${value}"`);
    for (const [index, key] of doc.key.entries()) {
        const type = column(key, `${path}/key/${index}`);
        if (type.kind !== 'scalar' || type.nullable) {
            fail(`${path}/key/${index}`, `key column ${key} must be a scalar that isn't nullable`);
        }
    }
    for (const [index, immutable] of doc.immutable.entries()) {
        column(immutable, `${path}/immutable/${index}`);
    }
    checkNames(doc.facts, `${path}/facts`, 'Fact');
    const rowFacts = new Map<string, RowFactInfo>();
    for (const [index, fact] of doc.facts.entries()) {
        const at = `${path}/facts/${index}`;
        if (viewerFacts.has(fact.name)) {
            fail(`${at}/name`, `fact "${fact.name}" has the name of a viewer fact`);
        }
        for (const [keyIndex, key] of fact.key.entries()) {
            if (column(key, `${at}/key/${keyIndex}`).kind !== 'scalar') {
                fail(
                    `${at}/key/${keyIndex}`,
                    `a fact's key columns must be scalars, and ${key} is a set`
                );
            }
        }
        const type = parseFactType(fact.type);
        if (fact.relation !== undefined && !isRelational(type)) {
            fail(
                `${at}/relation`,
                `a relational fact is a set that isn't nullable, a nullable record, or a boolean that isn't nullable, not ${typeName(type)}`
            );
        }
        rowFacts.set(fact.name, { type, key: fact.key, relation: fact.relation ?? null });
    }
    checkNames(doc.code, `${path}/code`, 'Code rule');
    for (const [index, code] of doc.code.entries()) {
        const at = `${path}/code/${index}`;
        for (const [columnIndex, codeColumn] of code.columns.entries()) {
            column(codeColumn, `${at}/columns/${columnIndex}`);
        }
        for (const [factIndex, fact] of code.facts.entries()) {
            if (!viewerFacts.has(fact) && !rowFacts.has(fact)) {
                fail(`${at}/facts/${factIndex}`, `${name} has no fact "${fact}"`);
            }
        }
    }
    for (const [viewName, view] of sortedEntries(doc.views)) {
        const at = `${path}/views/${viewName}`;
        for (const [index, viewColumn] of view.columns.entries()) {
            column(viewColumn, `${at}/columns/${index}`);
        }
        for (const key of doc.key) {
            if (!view.columns.includes(key)) {
                fail(`${at}/columns`, `must include the key column ${key}`);
            }
        }
        // Deny rules first, as every walk over a view's rules goes
        checkNames(view.deny, `${at}/deny`, 'Deny rule');
        checkNames(view.allow, `${at}/allow`, 'Allow rule');
        checkNames(view.near, `${at}/near`, 'Near rule');
    }
    return {
        name,
        doc,
        columns,
        rowFacts,
        key: doc.key,
        immutable: new Set([...doc.key, ...doc.immutable]),
        codeDocs: new Map(doc.code.map(code => [code.name, code])),
    };
};

interface RuleSite {
    readonly kind: RuleKind;
    readonly rule: RuleDocument;
    readonly path: string;
}

const ruleSites = (name: string, doc: ResourceDocument): RuleSite[] =>
    sortedEntries(doc.views).flatMap(([viewName, view]) => [
        ...view.deny.map((rule, index) => ({
            rule,
            kind: 'deny' as const,
            path: `/resources/${name}/views/${viewName}/deny/${index}`,
        })),
        ...view.allow.map((rule, index) => ({
            rule,
            kind: 'allow' as const,
            path: `/resources/${name}/views/${viewName}/allow/${index}`,
        })),
        ...view.near.map((rule, index) => ({
            rule,
            kind: 'near' as const,
            path: `/resources/${name}/views/${viewName}/near/${index}`,
        })),
    ]);

const targetsOf = (rule: CompiledRule, tiers: readonly TierEntry[]): string[] =>
    rule.tiers
        .map(tier => tiers[tier - 1]!)
        .filter(entry => entry.kind === 'visible')
        .map(entry => `${entry.resource}.${entry.view}`);

/**
 * Checks the delegation graph between views is acyclic, so the depth of nested evaluation is bounded by the policy.
 *
 * @param edges - each view's delegation targets
 * @returns the longest chain, and every edge in order
 * @throws {LamassuPolicyError} naming the cycle
 */
const checkDelegations = (
    edges: ReadonlyMap<string, ReadonlySet<string>>
): { depth: number; list: { from: string; to: string }[] } => {
    const depth = new Map<string, number>();
    const visiting: string[] = [];
    const visit = (node: string): number => {
        const known = depth.get(node);
        if (known !== undefined) {
            return known;
        }
        const index = visiting.indexOf(node);
        if (index !== -1) {
            const [resource, view] = node.split('.') as [string, string];
            fail(
                `/resources/${resource}/views/${view}`,
                `delegates in a cycle: ${[...visiting.slice(index), node].join(' -> ')}`
            );
        }
        visiting.push(node);
        let longest = 0;
        for (const next of edges.get(node)!) {
            longest = Math.max(longest, 1 + visit(next));
        }
        visiting.pop();
        depth.set(node, longest);
        return longest;
    };
    let longest = 0;
    for (const node of edges.keys()) {
        longest = Math.max(longest, visit(node));
    }
    return {
        depth: longest,
        list: [...edges].flatMap(([from, targets]) => [...targets].map(to => ({ from, to }))),
    };
};

/**
 * Checks a structurally valid document means something, and compiles it: names resolve, comparisons type-check, the
 * delegation graph is acyclic, and every derivation (tiers, required facts, copy-safety) is computed once.
 *
 * @param doc - a document that passed `checkShape`
 * @param implementations - code rule implementations
 * @returns the compiled policy
 * @throws {LamassuPolicyError} with `kind: 'meaning'`
 */
export const analyze = (
    doc: PolicyDocument,
    implementations: CodeImplementations
): CompiledPolicy => {
    checkNames(doc.facts, '/facts', 'Viewer fact');
    const viewerFacts = new Map(doc.facts.map(fact => [fact.name, parseFactType(fact.type)]));
    const drafts = new Map(
        sortedEntries(doc.resources).map(([name, resource]) => [
            name,
            draftResource(name, resource, viewerFacts),
        ])
    );
    for (const [resource, codes] of sortedEntries(implementations)) {
        for (const name of Object.keys(codes).toSorted(byCodeUnit)) {
            if (drafts.get(resource)?.codeDocs.has(name) !== true) {
                fail(
                    `/resources/${resource}/code`,
                    `an implementation is given for undeclared code rule "${name}"`
                );
            }
        }
    }
    const resources = new Map<string, CompiledResource>();
    const requiredViewer = new Set<string>();
    const requiredRow = new Map<string, Set<string>>();
    const requiredLoaders = new Set<string>();
    const edges = new Map<string, Set<string>>();
    for (const [name, draft] of drafts) {
        const scope: Scope = { doc, viewerFacts, resourceName: name, resource: draft };
        const sites = ruleSites(name, draft.doc);
        const referenced = new Map<string, string | Condition>();
        const denyReferenced = new Map<string, string | Condition>();
        const siteRefs = new Map<RuleSite, ReadonlyMap<string, string | Condition>>();
        for (const site of sites) {
            const refs = new Map<string, string | Condition>();
            collect(scope, site.rule.condition, `${site.path}/condition`, refs);
            siteRefs.set(site, refs);
            for (const [ref, value] of refs) {
                (site.kind === 'deny' ? denyReferenced : referenced).set(ref, value);
            }
        }
        for (const [ref, value] of denyReferenced) {
            referenced.set(ref, value);
        }
        // Within each kind, what only allow and near rules read loads first: deny rules rarely hold, so a row no
        // rule in play can allow is settled `no-allow` before any deny lookup (SPEC.md, "Tiers").
        const allowFirst = <T extends { readonly name: string }>(
            entries: readonly T[]
        ): (T & { readonly readByDeny: boolean })[] => [
            ...entries
                .filter(entry => !denyReferenced.has(entry.name))
                .map(entry => ({ ...entry, readByDeny: false })),
            ...entries
                .filter(entry => denyReferenced.has(entry.name))
                .map(entry => ({ ...entry, readByDeny: true })),
        ];
        const tiers: TierEntry[] = [
            ...allowFirst(
                doc.facts
                    .filter(fact => referenced.has(fact.name))
                    .map(fact => ({
                        kind: 'viewer' as const,
                        name: fact.name,
                        type: viewerFacts.get(fact.name)!,
                    }))
            ),
            ...allowFirst(
                draft.doc.facts
                    .filter(fact => referenced.has(fact.name))
                    .map(fact => ({
                        kind: 'row' as const,
                        name: fact.name,
                        key: fact.key,
                        type: draft.rowFacts.get(fact.name)!.type,
                        relation: draft.rowFacts.get(fact.name)!.relation,
                    }))
            ),
            // Delegations last, in name order: names are ASCII, so every language sorts them alike
            ...allowFirst(
                [...referenced]
                    .filter(
                        (entry): entry is [string, Condition & { visible: unknown }] =>
                            typeof entry[1] !== 'string'
                    )
                    .map(([visible, condition]) => {
                        const { view, via } = (
                            condition as { visible: { view: string; via: readonly string[] } }
                        ).visible;
                        const [resource] = view.split('.') as [string, string];
                        return {
                            resource,
                            via,
                            kind: 'visible' as const,
                            name: visible,
                            view: view.slice(resource.length + 1),
                            // A via has as many columns as the target's key (checked by collect)
                            self:
                                resource === name &&
                                via.every((column, index) => column === draft.key[index]),
                        };
                    })
                    .toSorted((a, b) => byCodeUnit(a.name, b.name))
            ),
        ];
        const tierOf = new Map(tiers.map((entry, index) => [entry.name, index + 1]));
        const code = new Map<string, CompiledCode>();
        for (const [index, codeDoc] of draft.doc.code.entries()) {
            // Own properties only: an `Object.prototype` method named like a code rule is no implementation of it
            const implementation = own(own(implementations, name), codeDoc.name);
            if (implementation === undefined) {
                fail(
                    `/resources/${name}/code/${index}`,
                    `no implementation is given for code rule "${codeDoc.name}"`
                );
            }
            if (typeof implementation !== 'function') {
                fail(
                    `/resources/${name}/code/${index}`,
                    `the implementation of code rule "${codeDoc.name}" must be a function`
                );
            }
            code.set(codeDoc.name, {
                resource: name,
                name: codeDoc.name,
                columns: codeDoc.columns,
                facts: codeDoc.facts.map(fact => ({ name: fact, tier: tierOf.get(fact) ?? 0 })),
                implementation: implementation as CodeImplementation,
            });
        }
        const isCopySafeTier = (tier: number): boolean => {
            const entry = tiers[tier - 1]!;
            if (entry.kind === 'viewer') {
                return true;
            }
            if (entry.kind === 'row') {
                return entry.key.every(column => draft.immutable.has(column));
            }
            return !entry.self && entry.via.every(column => draft.immutable.has(column));
        };
        const compileRule = (site: RuleSite): CompiledRule => {
            const condition = compileCondition(
                scope,
                tierOf,
                code,
                site.rule.condition,
                `${site.path}/condition`
            );
            const ruleTiers = siteRefs
                .get(site)!
                .keys()
                .map(ref => tierOf.get(ref)!)
                .toArray()
                .toSorted((a, b) => a - b);
            const columns = new Set<string>();
            directColumns(condition, columns);
            const direct = [...columns];
            for (const tier of ruleTiers) {
                const entry = tiers[tier - 1]!;
                for (const column of tierColumns(entry)) {
                    columns.add(column);
                }
            }
            const isWithCode = hasCode(condition);
            return {
                kind: site.kind,
                name: site.rule.name,
                reason: site.rule.reason ?? null,
                tiers: ruleTiers,
                tier: ruleTiers.at(-1) ?? 0,
                copySafe:
                    !isWithCode &&
                    direct.every(column => draft.immutable.has(column)) &&
                    ruleTiers.every(tier => isCopySafeTier(tier)),
                code: isWithCode,
                condition,
                columns,
            };
        };
        const views = new Map<string, CompiledView>();
        const compiledSites = sites.map(site => ({ site, rule: compileRule(site) }));
        for (const [viewName, viewDoc] of sortedEntries(draft.doc.views)) {
            const id = `${name}.${viewName}`;
            const ofView = compiledSites.filter(({ site }) =>
                site.path.startsWith(`/resources/${name}/views/${viewName}/`)
            );
            const deny = ofView.filter(({ site }) => site.kind === 'deny').map(({ rule }) => rule);
            const allow = ofView
                .filter(({ site }) => site.kind === 'allow')
                .map(({ rule }) => rule);
            const near = ofView.filter(({ site }) => site.kind === 'near').map(({ rule }) => rule);
            views.set(viewName, {
                resource: name,
                name: viewName,
                columns: viewDoc.columns,
                id,
                allow,
                deny,
                near,
            });
            edges.set(
                id,
                new Set([...deny, ...allow, ...near].flatMap(rule => targetsOf(rule, tiers)))
            );
            for (const rule of deny) {
                for (const tier of rule.tiers) {
                    const entry = tiers[tier - 1]!;
                    if (entry.kind === 'viewer') {
                        requiredViewer.add(entry.name);
                    } else if (entry.kind === 'row') {
                        const facts = requiredRow.get(name) ?? new Set<string>();
                        facts.add(entry.name);
                        requiredRow.set(name, facts);
                    } else if (!entry.self) {
                        requiredLoaders.add(entry.resource);
                    }
                }
            }
        }
        resources.set(name, {
            key: draft.key,
            columns: draft.columns,
            immutable: draft.immutable,
            rowFacts: draft.rowFacts,
            name,
            code,
            tiers,
            views,
        });
    }
    const { depth, list } = checkDelegations(edges);
    return {
        viewerFacts,
        resources,
        document: doc,
        subject: doc.subject,
        required: {
            viewerFacts: doc.facts.map(fact => fact.name).filter(fact => requiredViewer.has(fact)),
            rowFacts: new Map(
                [...requiredRow].map(([resource, facts]) => [
                    resource,
                    doc.resources[resource]!.facts.map(fact => fact.name).filter(fact =>
                        facts.has(fact)
                    ),
                ])
            ),
            loaders: requiredLoaders.values().toArray().toSorted(byCodeUnit),
        },
        delegationDepth: depth,
        delegations: list,
    };
};
