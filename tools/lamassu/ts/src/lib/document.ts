import { LamassuPolicyError } from '#internal/lib/errors.js';
import { isBlank, isWellFormed, nameHint } from '#internal/lib/text.js';

/**
 * The policy document: the plain-data form of a policy (SPEC.md, "Policy documents"). The typed builder writes one,
 * an imported spec file is one, and `definePolicy` reads only this form, so both ways of writing a policy behave the
 * same. `policy.schema.json`, published beside the code, describes the same shape.
 */

/**
 * The version of SPEC.md a document follows, in its `lamassu` field.
 */
export type DocumentVersion = '0.3';

/**
 * A scalar type: strings, safe integers, booleans, and timestamps as integer milliseconds since the epoch.
 */
export type ScalarTypeName = 'boolean' | 'integer' | 'string' | 'timestamp';

/**
 * A set of strings or of integers, read and written as an array (order and duplicates don't matter).
 */
export type SetTypeName = 'set<integer>' | 'set<string>';

/**
 * The type of a column, or of a field of a record fact. A `?` suffix allows `null`.
 */
export type ValueTypeName = `${ScalarTypeName | SetTypeName}?` | ScalarTypeName | SetTypeName;

/**
 * A record: a fact made of named fields (such as a share with its views and expiry), or `null` when `nullable`.
 */
export interface RecordType {
    readonly fields: Readonly<Record<string, ValueTypeName>>;
    readonly nullable: boolean;
}

/**
 * The type of a fact's value.
 */
export type FactType = RecordType | ValueTypeName;

/**
 * A value a rule reads: a column of the row, a fact (or one field of a record fact), the gate's `now` or subject, or
 * a literal. In the rules of an update that see the change (`update`, a group's `rules` and its transitions), `after`
 * reads a column's value after the update; everything else reads the row as it is.
 */
export type Operand =
    | { readonly after: string }
    | { readonly column: string }
    | { readonly context: 'now' | 'subject' }
    | { readonly fact: string; readonly field?: string }
    | { readonly literal: boolean | number | string | readonly number[] | readonly string[] };

/**
 * A condition in the closed rule language (SPEC.md, "Conditions").
 */
export type Condition =
    | { readonly and: readonly Condition[] }
    | { readonly code: string }
    | { readonly const: boolean }
    | { readonly eq: readonly [Operand, Operand] }
    | { readonly ge: readonly [Operand, Operand] }
    | { readonly gt: readonly [Operand, Operand] }
    | { readonly in: readonly [Operand, Operand] }
    | { readonly intersects: readonly [Operand, Operand] }
    | { readonly isNull: Operand }
    | { readonly le: readonly [Operand, Operand] }
    | { readonly lt: readonly [Operand, Operand] }
    | { readonly ne: readonly [Operand, Operand] }
    | { readonly not: Condition }
    | { readonly or: readonly Condition[] }
    | { readonly visible: { readonly view: string; readonly via: readonly string[] } };

/**
 * One allow, deny or boundary rule.
 */
export interface RuleDocument {
    readonly name: string;
    readonly condition: Condition;
    /**
     * A code safe to show the user when this rule is why access was denied.
     */
    readonly reason?: string;
}

/**
 * A view: a group of columns (always including the key), with the rules that decide who sees it. `boundary` rules replace
 * the allow rules for a service acting about a subject; a view with none allows such a service nothing.
 */
export interface ViewDocument {
    readonly columns: readonly string[];
    readonly allow: readonly RuleDocument[];
    readonly deny: readonly RuleDocument[];
    readonly boundary: readonly RuleDocument[];
}

/**
 * A fact of the viewer, loaded once per gate.
 */
export interface ViewerFactDocument {
    readonly name: string;
    readonly type: FactType;
}

/**
 * The relation a row fact is read from (SPEC.md, "Relational facts"): its rows matching the fact's key (`key`), or the
 * key and the gate's subject (`keyAndSubject`). The gate still reads only the loader; the relation is the contract the
 * loader keeps, which lets scope translators read the same relation in SQL.
 */
export type FactRelation = 'key' | 'keyAndSubject';

/**
 * A fact of a row, loaded in batches by the values of its key columns.
 */
export interface RowFactDocument {
    readonly name: string;
    readonly key: readonly string[];
    readonly type: FactType;
    readonly relation?: FactRelation;
}

/**
 * A code rule's declaration: what it reads. Its implementation is supplied when the policy is defined.
 */
export interface CodeDocument {
    readonly name: string;
    readonly columns: readonly string[];
    readonly facts: readonly string[];
}

/**
 * The allow and deny rules of one write check: it allows when no deny rule holds and an allow rule does.
 */
export interface RuleSetDocument {
    readonly allow: readonly RuleDocument[];
    readonly deny: readonly RuleDocument[];
}

/**
 * What must hold for the writer once a write is made, decided on the row it makes, before anything is written: it can
 * still read a view (`keepsVisible`), or it may lose sight of the row, for the reason given (a hand-off).
 */
export type AfterDocument =
    | { readonly keepsVisible: string }
    | { readonly mayLoseVisibility: string };

/**
 * One allowed change of a transition table: from one value of the group's column to another.
 */
export interface TransitionDocument {
    readonly from: boolean | number | string;
    readonly to: boolean | number | string;
    readonly rules: RuleSetDocument;
}

/**
 * A field group: columns an update changes together, with the rules a change to any of them needs. Plain `rules` see
 * the change; `transitions` list, for its one column, each change of value allowed and its rules; `leave` and `enter`
 * (a move) are decided on the row as it is and as it will be.
 */
export type GroupDocument =
    | {
          readonly columns: readonly string[];
          readonly leave: RuleSetDocument;
          readonly enter: RuleSetDocument;
      }
    | { readonly columns: readonly string[]; readonly rules: RuleSetDocument }
    | { readonly columns: readonly string[]; readonly transitions: readonly TransitionDocument[] };

/**
 * A named update: the field groups it may change, and what must hold afterwards.
 */
export interface OpDocument {
    readonly groups: readonly string[];
    readonly after: AfterDocument;
}

/**
 * How a resource's rows are written (SPEC.md, "Writes").
 */
export interface WritesDocument {
    /**
     * The view a writer must hold on a row to update or delete it; without it the row is not found.
     */
    readonly target: string;
    /**
     * One rule set per foreign key column, decided on the row as it will be when it is created or the column changes.
     */
    readonly references: Readonly<Record<string, RuleSetDocument>>;
    /**
     * Every column that isn't immutable, in exactly one group.
     */
    readonly groups: Readonly<Record<string, GroupDocument>>;
    readonly create: { readonly rules: RuleSetDocument; readonly after: AfterDocument };
    /**
     * Rules every update runs, seeing the change.
     */
    readonly update: RuleSetDocument;
    readonly delete: RuleSetDocument;
    readonly ops: Readonly<Record<string, OpDocument>>;
    /**
     * Allows upserts by the key, checking the reference rule of `scopedBy` (a key column) before looking for the row.
     */
    readonly upsert?: { readonly scopedBy: string };
}

/**
 * A resource type: its key, columns, facts, code rules and views, and how its rows are written.
 */
export interface ResourceDocument {
    readonly key: readonly string[];
    readonly columns: Readonly<Record<string, ValueTypeName>>;
    readonly immutable: readonly string[];
    readonly facts: readonly RowFactDocument[];
    readonly code: readonly CodeDocument[];
    readonly views: Readonly<Record<string, ViewDocument>>;
    readonly writes?: WritesDocument;
}

/**
 * A whole policy, as plain data.
 */
export interface PolicyDocument {
    readonly lamassu: DocumentVersion;
    readonly subject: 'integer' | 'string';
    readonly facts: readonly ViewerFactDocument[];
    readonly resources: Readonly<Record<string, ResourceDocument>>;
}

/**
 * Names of resources, columns, facts, views, rules and code rules: ASCII, so every language orders and compares them
 * the same way.
 */
export const identifierPattern = /^[A-Za-z]\w*$/v;

/**
 * A view's id: `resource.view`.
 */
export const viewIdPattern = /^[A-Za-z]\w*\.[A-Za-z]\w*$/v;

/**
 * Every type name a column or record field may have.
 */
export const valueTypeNames: readonly string[] = [
    'boolean',
    'boolean?',
    'integer',
    'integer?',
    'set<integer>',
    'set<integer>?',
    'set<string>',
    'set<string>?',
    'string',
    'string?',
    'timestamp',
    'timestamp?',
];

const comparisons = ['eq', 'ge', 'gt', 'in', 'intersects', 'le', 'lt', 'ne'] as const;
const operators: readonly string[] = [
    'and',
    'code',
    'const',
    ...comparisons,
    'isNull',
    'not',
    'or',
    'visible',
];

const operatorList = operators.map(name => `"${name}"`).join(', ');

const fail = (path: string, message: string): never => {
    throw new LamassuPolicyError('shape', path, message);
};

/**
 * Whether a value is an object that isn't an array.
 *
 * @param value - candidate
 * @returns whether its keys can be read
 */
export const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Orders names by UTF-16 code units, the order every walk over a JSON object uses (SPEC.md section 2), so results never
 * depend on the order a parser kept an object's keys in.
 *
 * @param a - a name
 * @param b - another name
 * @returns negative, zero or positive, as `a` sorts before, with or after `b`
 */
// eslint-disable-next-line sonarjs/strings-comparison -- code-unit order is the point: it is the same in every language
export const byCodeUnit = (a: string, b: string): number => Number(a > b) - Number(a < b);

/**
 * An object's entries, ordered by name in code-unit order.
 *
 * @param value - an object of names, from a policy document
 * @returns its own entries, sorted by key
 */
export const sortedEntries = <V>(value: Readonly<Record<string, V>>): [string, V][] =>
    Object.entries(value).toSorted(([a], [b]) => byCodeUnit(a, b));

/**
 * Escapes a name as a JSON pointer reference token (RFC 6901): `~` as `~0`, `/` as `~1`.
 *
 * @param name - an object key
 * @returns the escaped name, safe to append to a pointer after a `/`
 */
export const token = (name: string): string => name.replaceAll('~', '~0').replaceAll('/', '~1');

/**
 * Checks an object has no key but the ones it may have, so a misspelt one (`denies` for `deny`) is an error rather than
 * ignored.
 *
 * @param value - the object
 * @param path - JSON pointer of `value`, for the error
 * @param keys - keys it may have
 * @throws {LamassuPolicyError} naming the first other key, in code-unit order, and the one it was probably meant to be
 */
export const onlyKeys = (value: object, path: string, keys: readonly string[]): void => {
    const extra = Object.keys(value)
        .toSorted(byCodeUnit)
        .find(key => !keys.includes(key));
    if (extra !== undefined) {
        fail(path, `may not have "${extra}" ${nameHint(extra, keys)}`);
    }
};

/**
 * Checks `value` is an object with every `required` key and no keys outside `required` and `optional`.
 *
 * @param value - candidate
 * @param path - JSON pointer of `value`, for the error
 * @param required - keys it must have
 * @param optional - keys it may have
 * @returns `value`, typed as an object
 */
const object = (
    value: unknown,
    path: string,
    required: readonly string[],
    optional: readonly string[] = []
): Readonly<Record<string, unknown>> => {
    if (!isObject(value)) {
        return fail(path, 'must be an object');
    }
    for (const key of required) {
        if (!Object.hasOwn(value, key)) {
            fail(path, `must have "${key}"`);
        }
    }
    onlyKeys(value, path, [...required, ...optional]);
    return value;
};

const array = (value: unknown, path: string): readonly unknown[] =>
    Array.isArray(value) ? value : fail(path, 'must be an array');

const identifier = (value: unknown, path: string): string =>
    typeof value === 'string' && identifierPattern.test(value)
        ? value
        : fail(path, 'must be a name: an ASCII letter, then letters, digits or _');

/**
 * Checks a list of distinct names.
 *
 * @param value - candidate
 * @param path - JSON pointer of `value`
 * @param isRequired - whether it must hold at least one name
 */
const names = (value: unknown, path: string, isRequired: boolean): void => {
    const items = array(value, path);
    if (isRequired && items.length === 0) {
        fail(path, 'must hold at least one name');
    }
    const seen = new Set<string>();
    for (const [index, item] of items.entries()) {
        const name = identifier(item, `${path}/${index}`);
        if (seen.has(name)) {
            fail(path, `holds "${name}" twice`);
        }
        seen.add(name);
    }
};

const nameMap = (value: unknown, path: string): Readonly<Record<string, unknown>> => {
    if (!isObject(value)) {
        return fail(path, 'must be an object');
    }
    for (const key of Object.keys(value).toSorted(byCodeUnit)) {
        identifier(key, `${path}/${token(key)}`);
    }
    return value;
};

const valueType = (value: unknown, path: string): void => {
    if (typeof value !== 'string' || !valueTypeNames.includes(value)) {
        fail(path, `must be one of ${valueTypeNames.join(', ')}`);
    }
};

const factType = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
        valueType(value, path);
        return;
    }
    const record = object(value, path, ['fields', 'nullable']);
    const fields = nameMap(record.fields, `${path}/fields`);
    for (const [name, type] of sortedEntries(fields)) {
        valueType(type, `${path}/fields/${name}`);
    }
    if (typeof record.nullable !== 'boolean') {
        fail(`${path}/nullable`, 'must be a boolean');
    }
};

const isSafeInteger = (value: unknown): boolean => Number.isSafeInteger(value);

/**
 * Checks a string of the policy is well-formed Unicode (SPEC.md section 2, "Strings").
 *
 * @param value - a string of the policy
 * @param path - where it is
 * @throws {LamassuPolicyError} a shape error when it holds a lone surrogate
 */
const wellFormed = (value: string, path: string): void => {
    if (!isWellFormed(value)) {
        fail(path, 'must be well-formed Unicode, with no lone surrogate');
    }
};

const literal = (value: unknown, path: string): void => {
    if (typeof value === 'string') {
        wellFormed(value, path);
        return;
    }
    if (typeof value === 'boolean' || isSafeInteger(value)) {
        return;
    }
    if (Array.isArray(value)) {
        if (value.every(item => typeof item === 'string')) {
            for (const [index, item] of value.entries()) {
                wellFormed(item, `${path}/${index}`);
            }
            return;
        }
        if (value.every(item => isSafeInteger(item))) {
            return;
        }
        fail(path, 'must be an array of strings or an array of safe integers');
    }
    fail(
        path,
        'must be a string, a safe integer, a boolean, or an array of strings or of safe integers'
    );
};

const operand = (value: unknown, path: string): void => {
    if (!isObject(value)) {
        fail(path, 'must be an object');
        return;
    }
    if (Object.hasOwn(value, 'column')) {
        identifier(object(value, path, ['column']).column, `${path}/column`);
    } else if (Object.hasOwn(value, 'after')) {
        identifier(object(value, path, ['after']).after, `${path}/after`);
    } else if (Object.hasOwn(value, 'fact')) {
        const ref = object(value, path, ['fact'], ['field']);
        identifier(ref.fact, `${path}/fact`);
        if (Object.hasOwn(ref, 'field')) {
            identifier(ref.field, `${path}/field`);
        }
    } else if (Object.hasOwn(value, 'context')) {
        const { context } = object(value, path, ['context']);
        if (context !== 'now' && context !== 'subject') {
            fail(`${path}/context`, 'must be "now" or "subject"');
        }
    } else if (Object.hasOwn(value, 'literal')) {
        literal(object(value, path, ['literal']).literal, `${path}/literal`);
    } else {
        fail(path, 'must have one of "column", "after", "fact", "context" or "literal"');
    }
};

/**
 * Checks a condition's shape, recursively.
 *
 * @param value - candidate
 * @param path - JSON pointer of `value`
 */
const condition = (value: unknown, path: string): void => {
    if (!isObject(value)) {
        fail(path, 'must be an object');
        return;
    }
    const keys = Object.keys(value);
    const [op] = keys;
    if (op === undefined || keys.length !== 1 || !operators.includes(op)) {
        fail(path, `must have exactly one of ${operatorList}`);
        return;
    }
    const argument = value[op];
    const at = `${path}/${op}`;
    switch (op) {
        case 'and':
        case 'or': {
            const parts = array(argument, at);
            if (parts.length === 0) {
                fail(at, 'must hold at least 1 condition');
            }
            for (const [index, part] of parts.entries()) {
                condition(part, `${at}/${index}`);
            }
            break;
        }
        case 'not': {
            condition(argument, at);
            break;
        }
        case 'const': {
            if (typeof argument !== 'boolean') {
                fail(at, 'must be a boolean');
            }
            break;
        }
        case 'isNull': {
            operand(argument, at);
            break;
        }
        case 'code': {
            identifier(argument, at);
            break;
        }
        case 'visible': {
            const target = object(argument, at, ['view', 'via']);
            if (typeof target.view !== 'string' || !viewIdPattern.test(target.view)) {
                fail(`${at}/view`, 'must be a view id: resource.view');
            }
            names(target.via, `${at}/via`, true);
            break;
        }
        default: {
            const pair = array(argument, at);
            if (pair.length !== 2) {
                fail(at, 'must hold exactly 2 operands');
            }
            operand(pair[0], `${at}/0`);
            operand(pair[1], `${at}/1`);
        }
    }
};

const rule = (value: unknown, path: string): void => {
    const doc = object(value, path, ['name', 'condition'], ['reason']);
    identifier(doc.name, `${path}/name`);
    condition(doc.condition, `${path}/condition`);
    if (!Object.hasOwn(doc, 'reason')) {
        return;
    }
    if (typeof doc.reason !== 'string' || isBlank(doc.reason)) {
        fail(`${path}/reason`, 'must be a non-blank string');
    }
    wellFormed(doc.reason as string, `${path}/reason`);
};

const rules = (value: unknown, path: string): void => {
    for (const [index, item] of array(value, path).entries()) {
        rule(item, `${path}/${index}`);
    }
};

const ruleSet = (value: unknown, path: string): void => {
    const doc = object(value, path, ['allow', 'deny']);
    rules(doc.allow, `${path}/allow`);
    rules(doc.deny, `${path}/deny`);
};

const after = (value: unknown, path: string): void => {
    if (isObject(value) && Object.hasOwn(value, 'mayLoseVisibility')) {
        const { mayLoseVisibility } = object(value, path, ['mayLoseVisibility']);
        if (typeof mayLoseVisibility !== 'string' || isBlank(mayLoseVisibility)) {
            fail(
                `${path}/mayLoseVisibility`,
                'must be a non-blank string: why the writer may lose sight of the row'
            );
        }
        wellFormed(mayLoseVisibility as string, `${path}/mayLoseVisibility`);
        return;
    }
    identifier(object(value, path, ['keepsVisible']).keepsVisible, `${path}/keepsVisible`);
};

const scalarLiteral = (value: unknown, path: string): void => {
    if (typeof value !== 'string' && typeof value !== 'boolean' && !isSafeInteger(value)) {
        fail(path, 'must be a string, a safe integer or a boolean');
    }
    if (typeof value === 'string') {
        wellFormed(value, path);
    }
};

const group = (value: unknown, path: string): void => {
    let doc: Readonly<Record<string, unknown>>;
    if (isObject(value) && Object.hasOwn(value, 'transitions')) {
        doc = object(value, path, ['columns', 'transitions']);
    } else if (
        isObject(value) &&
        (Object.hasOwn(value, 'leave') || Object.hasOwn(value, 'enter'))
    ) {
        doc = object(value, path, ['columns', 'leave', 'enter']);
    } else {
        doc = object(value, path, ['columns', 'rules']);
    }
    names(doc.columns, `${path}/columns`, true);
    if (Object.hasOwn(doc, 'transitions')) {
        const pairs = array(doc.transitions, `${path}/transitions`);
        if (pairs.length === 0) {
            fail(`${path}/transitions`, 'must hold at least 1 transition');
        }
        for (const [index, pair] of pairs.entries()) {
            const at = `${path}/transitions/${index}`;
            const transition = object(pair, at, ['from', 'to', 'rules']);
            scalarLiteral(transition.from, `${at}/from`);
            scalarLiteral(transition.to, `${at}/to`);
            ruleSet(transition.rules, `${at}/rules`);
        }
    } else if (Object.hasOwn(doc, 'leave')) {
        ruleSet(doc.leave, `${path}/leave`);
        ruleSet(doc.enter, `${path}/enter`);
    } else {
        ruleSet(doc.rules, `${path}/rules`);
    }
};

const writes = (value: unknown, path: string): void => {
    const doc = object(
        value,
        path,
        ['target', 'references', 'groups', 'create', 'update', 'delete', 'ops'],
        ['upsert']
    );
    identifier(doc.target, `${path}/target`);
    const references = nameMap(doc.references, `${path}/references`);
    for (const [name, set] of sortedEntries(references)) {
        ruleSet(set, `${path}/references/${name}`);
    }
    const groups = nameMap(doc.groups, `${path}/groups`);
    for (const [name, groupDoc] of sortedEntries(groups)) {
        group(groupDoc, `${path}/groups/${name}`);
    }
    const create = object(doc.create, `${path}/create`, ['rules', 'after']);
    ruleSet(create.rules, `${path}/create/rules`);
    after(create.after, `${path}/create/after`);
    ruleSet(doc.update, `${path}/update`);
    ruleSet(doc.delete, `${path}/delete`);
    const ops = nameMap(doc.ops, `${path}/ops`);
    for (const [name, op] of sortedEntries(ops)) {
        const at = `${path}/ops/${name}`;
        const opDoc = object(op, at, ['groups', 'after']);
        names(opDoc.groups, `${at}/groups`, true);
        after(opDoc.after, `${at}/after`);
    }
    if (!Object.hasOwn(doc, 'upsert')) {
        return;
    }
    const upsert = object(doc.upsert, `${path}/upsert`, ['scopedBy']);
    identifier(upsert.scopedBy, `${path}/upsert/scopedBy`);
};

const resource = (value: unknown, path: string): void => {
    const doc = object(
        value,
        path,
        ['key', 'columns', 'immutable', 'facts', 'code', 'views'],
        ['writes']
    );
    names(doc.key, `${path}/key`, true);
    const columns = nameMap(doc.columns, `${path}/columns`);
    for (const [name, type] of sortedEntries(columns)) {
        valueType(type, `${path}/columns/${name}`);
    }
    names(doc.immutable, `${path}/immutable`, false);
    for (const [index, fact] of array(doc.facts, `${path}/facts`).entries()) {
        const at = `${path}/facts/${index}`;
        const factDoc = object(fact, at, ['name', 'key', 'type'], ['relation']);
        identifier(factDoc.name, `${at}/name`);
        names(factDoc.key, `${at}/key`, true);
        factType(factDoc.type, `${at}/type`);
        if (
            Object.hasOwn(factDoc, 'relation') &&
            factDoc.relation !== 'key' &&
            factDoc.relation !== 'keyAndSubject'
        ) {
            fail(`${at}/relation`, 'must be "key" or "keyAndSubject"');
        }
    }
    for (const [index, code] of array(doc.code, `${path}/code`).entries()) {
        const at = `${path}/code/${index}`;
        const codeDoc = object(code, at, ['name', 'columns', 'facts']);
        identifier(codeDoc.name, `${at}/name`);
        names(codeDoc.columns, `${at}/columns`, false);
        names(codeDoc.facts, `${at}/facts`, false);
    }
    const views = nameMap(doc.views, `${path}/views`);
    for (const [name, view] of sortedEntries(views)) {
        const at = `${path}/views/${name}`;
        const viewDoc = object(view, at, ['columns', 'allow', 'deny', 'boundary']);
        names(viewDoc.columns, `${at}/columns`, true);
        rules(viewDoc.allow, `${at}/allow`);
        rules(viewDoc.deny, `${at}/deny`);
        rules(viewDoc.boundary, `${at}/boundary`);
    }
    if (Object.hasOwn(doc, 'writes')) {
        writes(doc.writes, `${path}/writes`);
    }
};

/**
 * Checks a document has the shape `policy.schema.json` describes, and nothing more: names, types and references are
 * checked afterwards. Equivalent to validating against the schema, which a property test holds it to.
 *
 * @param value - an imported spec, or the builder's output
 * @returns the same value, typed
 * @throws {LamassuPolicyError} with `kind: 'shape'`, at the first place the shape is wrong: keys in the order SPEC.md
 * section 2 lists them, names in code-unit order, arrays in index order
 */
export const checkShape = (value: unknown): PolicyDocument => {
    const doc = object(value, '', ['lamassu', 'subject', 'facts', 'resources']);
    if (doc.lamassu !== '0.3') {
        fail('/lamassu', 'must be "0.3", the version of SPEC.md this implementation follows');
    }
    if (doc.subject !== 'string' && doc.subject !== 'integer') {
        fail('/subject', 'must be "string" or "integer"');
    }
    for (const [index, fact] of array(doc.facts, '/facts').entries()) {
        const at = `/facts/${index}`;
        const factDoc = object(fact, at, ['name', 'type']);
        identifier(factDoc.name, `${at}/name`);
        factType(factDoc.type, `${at}/type`);
    }
    const resources = nameMap(doc.resources, '/resources');
    for (const [name, resourceDoc] of sortedEntries(resources)) {
        resource(resourceDoc, `/resources/${name}`);
    }
    return value as PolicyDocument;
};
