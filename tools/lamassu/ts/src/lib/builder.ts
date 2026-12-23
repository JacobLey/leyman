import type { CodeImplementation } from '#internal/lib/analyze.js';
import type {
    CodeDocument,
    Condition,
    FactRelation,
    GroupDocument,
    Operand,
    RecordType,
    ResourceDocument,
    RuleDocument,
    RuleSetDocument,
    ValueTypeName,
    WritesDocument,
} from '#internal/lib/document.js';
import type { Policy } from '#internal/lib/policy.js';
import { isObject, onlyKeys, token } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { own } from '#internal/lib/own.js';
import { compilePolicy } from '#internal/lib/policy.js';

declare const phantom: unique symbol;

/**
 * The type of a fact: a value type, or a record of them.
 */
export type FactTypeInput = RecordType | ValueTypeName;

/**
 * A row fact in a schema: the columns it is keyed by, its type, and the relation it is read from, if any (SPEC.md,
 * "Relational facts").
 */
export interface RowFactInput {
    readonly key: string | readonly string[];
    readonly type: FactTypeInput;
    /**
     * Only for a set that isn't nullable, a nullable record, or `boolean`: anything else is a compile error.
     */
    readonly relation?: FactRelation;
}

/**
 * The fact types that may declare a relation: a set that isn't nullable, a nullable record, or `boolean`.
 *
 * @template T - a fact type
 */
export type RelationalType<T> = T extends 'boolean' | 'set<integer>' | 'set<string>'
    ? true
    : T extends { readonly nullable: true }
      ? true
      : false;

/**
 * A resource in a schema.
 */
export interface ResourceInput {
    readonly key: string | readonly string[];
    readonly columns: Readonly<Record<string, ValueTypeName>>;
    /**
     * Columns that never change once the row exists, which the datastore enforces. The key columns always count.
     */
    readonly immutable?: readonly string[];
    /**
     * Columns that hold another row's key: a resource's writes give each one reference rules, deciding which rows a
     * writer may point it at.
     */
    readonly foreignKeys?: readonly string[];
    readonly facts?: Readonly<Record<string, RowFactInput>>;
    /**
     * Each view's columns, which must include the key.
     */
    readonly views: Readonly<Record<string, readonly string[]>>;
}

/**
 * What a policy is made of before its rules: the subject's type, viewer facts and resources.
 */
export interface SchemaInput {
    readonly subject: 'integer' | 'string';
    readonly facts?: Readonly<Record<string, FactTypeInput>>;
    readonly resources: Readonly<Record<string, ResourceInput>>;
}

type FactsOf<R> = R extends { readonly facts: infer F } ? F : object;
type ColumnOf<R> = R extends { readonly columns: infer C } ? string & keyof C : never;
type OneOrMany<T> = T | readonly T[];

/**
 * Every key of an object type but the known ones, over each member of a union.
 *
 * @template T - the object type
 * @template Known - the keys it may have
 */
type OtherKeys<T, Known extends string> = T extends unknown
    ? Exclude<string & keyof T, Known>
    : never;

/**
 * Makes each key an object may not have a compile error on that key. An object given for a type parameter isn't checked
 * for excess keys, so a misspelt one would otherwise compile.
 *
 * @template T - the object type
 * @template Known - the keys it may have
 */
type OnlyKeys<T, Known extends string> = {
    readonly [K in OtherKeys<T, Known>]: {
        // An object, since a literal here would make the whole object `never` where the value is another literal
        readonly unknownKey: `${K} isn't a key this object may have`;
    };
};

/**
 * Narrows a schema so a column name that doesn't exist, or a misspelt key, is a compile error where it is written.
 *
 * @template S - the schema being checked, as written by the caller
 */
export type CheckSchema<S> = S extends { readonly resources: infer Resources }
    ? OnlyKeys<S, 'facts' | 'resources' | 'subject'> & {
          readonly resources: {
              readonly [R in keyof Resources]: OnlyKeys<
                  Resources[R],
                  'columns' | 'facts' | 'foreignKeys' | 'immutable' | 'key' | 'views'
              > & {
                  readonly key: OneOrMany<ColumnOf<Resources[R]>>;
                  readonly immutable?: readonly ColumnOf<Resources[R]>[];
                  readonly foreignKeys?: readonly ColumnOf<Resources[R]>[];
                  readonly facts?: {
                      readonly [F in keyof FactsOf<Resources[R]>]: OnlyKeys<
                          FactsOf<Resources[R]>[F],
                          'key' | 'relation' | 'type'
                      > & {
                          readonly key: OneOrMany<ColumnOf<Resources[R]>>;
                          readonly type: FactTypeInput;
                          readonly relation?: RelationalType<
                              FactsOf<Resources[R]>[F] extends { readonly type: infer T }
                                  ? T
                                  : never
                          > extends true
                              ? FactRelation
                              : never;
                      };
                  };
                  readonly views: Readonly<Record<string, readonly ColumnOf<Resources[R]>[]>>;
              };
          };
      }
    : never;

type BaseValue<B> = B extends 'set<string>'
    ? readonly string[]
    : B extends 'set<integer>'
      ? readonly number[]
      : B extends 'string'
        ? string
        : B extends 'boolean'
          ? boolean
          : B extends 'integer' | 'timestamp'
            ? number
            : never;

/**
 * The TypeScript type of a column or field type.
 *
 * @template T - a column or field type name, optionally ending in `?` for nullable
 */
export type ValueOf<T> = T extends `${infer B}?` ? BaseValue<B> | null : BaseValue<T>;

/**
 * The TypeScript type of a fact's value, as a code rule is given it.
 *
 * @template T - a fact type: a value type name or a record type
 */
export type FactValueOf<T> = T extends RecordType
    ?
          | { readonly [K in keyof T['fields']]: ValueOf<T['fields'][K]> }
          | (T['nullable'] extends true ? null : never)
    : ValueOf<T>;

type BaseInput<B> = B extends 'set<integer>'
    ? readonly (bigint | number)[]
    : B extends 'integer'
      ? bigint | number
      : B extends 'timestamp'
        ? bigint | number | Date
        : BaseValue<B>;

/**
 * The TypeScript type of a column as a row hands it to the gate: besides its value type, a `bigint` for an integer
 * (and in a set of them) or a timestamp, and a `Date` for a timestamp, as ORMs and drivers return them. The gate decides on the value,
 * and returns the row as it was handed in.
 *
 * @template T - a column type name, optionally ending in `?` for nullable
 */
export type InputValueOf<T> = T extends `${infer B}?` ? BaseInput<B> | null : BaseInput<T>;

/**
 * The TypeScript type of a fact's value as its loader may answer it: every encoding a row may hold it in (see
 * `InputValueOf`).
 *
 * @template T - a fact type: a value type name or a record type
 */
export type FactInputOf<T> = T extends RecordType
    ?
          | { readonly [K in keyof T['fields']]: InputValueOf<T['fields'][K]> }
          | (T['nullable'] extends true ? null : never)
    : InputValueOf<T>;

/**
 * A row of a resource as it is handed to the gate, and as the gate returns it (see `InputValueOf`).
 *
 * @template R - a resource input, whose `columns` give the row type
 */
export type InputRowOf<R> = R extends { readonly columns: infer C }
    ? { readonly [K in keyof C]: InputValueOf<C[K]> }
    : never;

/**
 * A row of a resource, by its schema.
 *
 * @template R - a resource input, whose `columns` give the row type
 */
export type RowOf<R> = R extends { readonly columns: infer C }
    ? { readonly [K in keyof C]: ValueOf<C[K]> }
    : never;

/**
 * A resource's key columns.
 *
 * @template R - a resource input, whose `key` names one column or several
 */
export type KeyColumnOf<R> = R extends { readonly key: infer K }
    ? K extends string
        ? K
        : K extends readonly (infer E)[]
          ? string & E
          : never
    : never;

/**
 * An operand's type as rules see it: a value type, `number` for a number literal (which compares with integers and
 * timestamps alike), or a record.
 */
type OpType = 'number' | FactTypeInput;

/**
 * A value a rule reads, typed by what it is and which facts reading it needs.
 *
 * @template T - its type
 * @template V - the viewer facts it reads
 * @template F - the row facts it reads
 */
export interface Op<T extends OpType, V extends string = never, F extends string = never> {
    readonly [phantom]?: { readonly type: T; readonly viewer: V; readonly row: F };
    readonly operand: Operand;
}

/**
 * A condition, typed by the facts and delegations it reads.
 *
 * @template V - the viewer facts it reads
 * @template F - the row facts it reads
 * @template L - the resources whose loader it needs, to evaluate a delegation
 * @template C - whether it runs a code rule
 */
export interface Cond<
    V extends string = never,
    F extends string = never,
    L extends string = never,
    C extends boolean = false,
> {
    readonly [phantom]?: {
        readonly viewer: V;
        readonly row: F;
        readonly loaders: L;
        readonly code: C;
    };
    readonly condition: Condition;
    readonly code: readonly CodeRule[];
}

/**
 * A rule: a name, a condition and an optional reason code, placed in a view's `allow`, `deny` or `boundary` list.
 *
 * @template V - names of the viewer facts the rule reads
 * @template F - names of the row facts the rule reads
 * @template L - names of the loaders (delegated resources) the rule reads
 */
export interface Rule<
    V extends string = string,
    F extends string = string,
    L extends string = string,
> {
    readonly [phantom]?: { readonly viewer: V; readonly row: F; readonly loaders: L };
    readonly rule: RuleDocument;
    readonly code: readonly CodeRule[];
}

interface CodeRule {
    readonly document: CodeDocument;
    readonly implementation: CodeImplementation;
}

/**
 * Whether two uses of a code rule's name are one code rule: the same function, which declares the same columns and
 * facts. A document declares each code rule once, so what one use declares is all that any use of the name is given.
 *
 * @param a - a use of the name
 * @param b - another use of it
 * @returns whether they are the same code rule
 */
const isSameCode = (a: CodeRule, b: CodeRule): boolean =>
    a.implementation === b.implementation &&
    JSON.stringify([a.document.columns, a.document.facts]) ===
        JSON.stringify([b.document.columns, b.document.facts]);

type Nullable<T extends OpType> = T extends `${string}?`
    ? T
    : T extends RecordType
      ? T['nullable'] extends true
          ? T
          : never
      : never;
type Base<T> = T extends `${infer B}?` ? B : T;
type Numeric = 'integer' | 'integer?' | 'number' | 'timestamp' | 'timestamp?';
type Scalar = 'boolean' | 'integer' | 'string' | 'timestamp';
type SetType = 'set<integer>' | 'set<integer>?' | 'set<string>' | 'set<string>?';

/**
 * What an operand of type `T` compares with for equality.
 *
 * @template T - the operand type being compared
 */
type EqualTo<T> =
    Base<T> extends 'number'
        ? number | Op<Numeric, string, string>
        : Base<T> extends 'integer' | 'timestamp'
          ? number | Op<'number' | `${Base<T>}?` | Base<T>, string, string>
          : Base<T> extends 'string'
            ? string | Op<'string' | 'string?', string, string>
            : Base<T> extends 'boolean'
              ? boolean | Op<'boolean' | 'boolean?', string, string>
              : never;

type ElementOf<T> =
    Base<T> extends 'set<string>' ? string : Base<T> extends 'set<integer>' ? number : never;
type Viewer<O> = O extends Op<OpType, infer V, string> ? V : never;
type RowFacts<O> = O extends Op<OpType, string, infer F> ? F : never;
type CondViewer<C> = C extends Cond<infer V, string, string, boolean> ? V : never;
type CondRow<C> = C extends Cond<string, infer F, string, boolean> ? F : never;
type CondLoaders<C> = C extends Cond<string, string, infer L, boolean> ? L : never;
type CondCode<C> = C extends Cond<string, string, string, infer K> ? K : never;
type Combined<Cs> = Cond<
    CondViewer<Cs>,
    CondRow<Cs>,
    CondLoaders<Cs>,
    true extends CondCode<Cs> ? true : false
>;

type ViewerFacts<S> = S extends { readonly facts: infer Facts } ? Facts : object;
type ResourceOf<S, R> = S extends { readonly resources: infer Resources }
    ? R extends keyof Resources
        ? Resources[R]
        : never
    : never;
type RowFactsOf<Res> = Res extends { readonly facts: infer Facts } ? Facts : object;
type FactTypeOf<S, R, N> = N extends keyof ViewerFacts<S>
    ? ViewerFacts<S>[N]
    : N extends keyof RowFactsOf<ResourceOf<S, R>>
      ? RowFactsOf<ResourceOf<S, R>>[N] extends { readonly type: infer T }
          ? T
          : never
      : never;
type AsOp<T> = T extends OpType ? T : never;
type FactName<S, R> = string & (keyof RowFactsOf<ResourceOf<S, R>> | keyof ViewerFacts<S>);
type AsViewer<S, N> = N extends keyof ViewerFacts<S> ? string & N : never;
type AsRow<S, N> = N extends keyof ViewerFacts<S> ? never : string & N;
type ColumnsOf<Res> = Res extends { readonly columns: infer C } ? C : never;
type FieldType<T, K> = T extends RecordType
    ? K extends keyof T['fields']
        ? T['nullable'] extends true
            ? `${Base<T['fields'][K]>}?`
            : T['fields'][K]
        : never
    : never;
type ViewIds<S> = S extends { readonly resources: infer Resources }
    ? {
          [R in keyof Resources]: Resources[R] extends { readonly views: infer Vs }
              ? `${string & R}.${string & keyof Vs}`
              : never;
      }[keyof Resources]
    : never;
type TargetResource<Id> = Id extends `${infer R}.${string}` ? R : never;
type ViaFor<S, R> = readonly ColumnOf<ResourceOf<S, R>>[];
type IsSelf<S, R, Id, Via> =
    TargetResource<Id> extends R
        ? Via extends readonly KeyColumnOf<ResourceOf<S, R>>[]
            ? true
            : false
        : false;
type FactValues<S, R, Fs extends readonly string[]> = {
    readonly [N in Fs[number]]: FactValueOf<FactTypeOf<S, R, N>>;
};

/**
 * The functions rules are written with, for one resource of a schema. Every name is checked against the schema.
 *
 * @template S - the schema the rules are written against
 * @template R - the name of the resource the kit is for
 */
export interface Kit<S extends SchemaInput, R extends string> {
    col: <C extends ColumnOf<ResourceOf<S, R>>>(column: C) => Op<ColumnsOf<ResourceOf<S, R>>[C]>;
    /**
     * A column's value after an update, as only the rules that see the change read it: `update` and a group's `rules`
     * or transitions (SPEC.md, "Writes"). Anywhere else the policy is refused.
     */
    after: <C extends ColumnOf<ResourceOf<S, R>>>(column: C) => Op<ColumnsOf<ResourceOf<S, R>>[C]>;
    fact: <N extends FactName<S, R>>(
        fact: N
    ) => Op<AsOp<FactTypeOf<S, R, N>>, AsViewer<S, N>, AsRow<S, N>>;
    field: <
        N extends FactName<S, R>,
        K extends string &
            keyof (FactTypeOf<S, R, N> extends RecordType ? FactTypeOf<S, R, N>['fields'] : never),
    >(
        fact: N,
        field: K
    ) => Op<AsOp<FieldType<FactTypeOf<S, R, N>, K>>, AsViewer<S, N>, AsRow<S, N>>;
    now: () => Op<'timestamp'>;
    /**
     * The subject: nullable, since an unbounded service has none.
     */
    subject: () => Op<`${S['subject']}?`>;
    eq: <
        A extends Op<'number' | `${Scalar}?` | Scalar, string, string>,
        B extends EqualTo<NoInfer<A> extends Op<infer T, string, string> ? T : never>,
    >(
        a: A,
        b: B
    ) => Cond<Viewer<A> | Viewer<B>, RowFacts<A> | RowFacts<B>>;
    ne: Kit<S, R>['eq'];
    lt: <
        A extends number | Op<Numeric, string, string>,
        B extends number | Op<Numeric, string, string>,
    >(
        a: A,
        b: B
    ) => Cond<Viewer<A> | Viewer<B>, RowFacts<A> | RowFacts<B>>;
    le: Kit<S, R>['lt'];
    gt: Kit<S, R>['lt'];
    ge: Kit<S, R>['lt'];
    in: <
        SetOp extends Op<SetType, string, string>,
        E extends
            | ElementOf<NoInfer<SetOp> extends Op<infer T, string, string> ? T : never>
            | Op<OpType, string, string>,
    >(
        element: E,
        set: SetOp
    ) => Cond<Viewer<E> | Viewer<SetOp>, RowFacts<E> | RowFacts<SetOp>>;
    intersects: <
        A extends Op<SetType, string, string>,
        B extends
            | Op<SetType, string, string>
            | readonly ElementOf<NoInfer<A> extends Op<infer T, string, string> ? T : never>[],
    >(
        a: A,
        b: B
    ) => Cond<Viewer<A> | Viewer<B>, RowFacts<A> | RowFacts<B>>;
    isNull: <A extends Op<OpType, string, string>>(
        value: A &
            (A extends Op<infer T, string, string>
                ? [Nullable<T>] extends [never]
                    ? never
                    : unknown
                : never)
    ) => Cond<Viewer<A>, RowFacts<A>>;
    /**
     * `value = true`.
     */
    is: <A extends Op<'boolean' | 'boolean?', string, string>>(
        value: A
    ) => Cond<Viewer<A>, RowFacts<A>>;
    and: <
        const Cs extends readonly [
            Cond<string, string, string, boolean>,
            ...Cond<string, string, string, boolean>[],
        ],
    >(
        ...parts: Cs
    ) => Combined<Cs[number]>;
    or: Kit<S, R>['and'];
    not: <C extends Cond<string, string, string, boolean>>(part: C) => C;
    constant: (isTrue: boolean) => Cond;
    /**
     * Holds when the principal may see `view` of the row `via` points to (SPEC.md, "Delegation").
     */
    visible: <Id extends ViewIds<S>, const Via extends ViaFor<S, R>>(
        view: Id,
        via: Via
    ) => Cond<never, never, IsSelf<S, R, Id, Via> extends true ? never : TargetResource<Id>>;
    /**
     * A rule written as code: opaque to every tool that reads the policy, never copy-safe, and reported to the audit
     * sink each time a call runs it. Prefer the closed language; use this only for what it can't say.
     */
    unsafeCode: <
        const Cols extends readonly ColumnOf<ResourceOf<S, R>>[],
        const Fs extends readonly FactName<S, R>[],
    >(
        name: string,
        declaration: {
            readonly columns: Cols;
            readonly facts: Fs;
        },
        isHeld: (
            row: Pick<RowOf<ResourceOf<S, R>>, Cols[number]>,
            facts: FactValues<S, R, Fs>,
            context: { readonly now: number; readonly subject: ValueOf<`${S['subject']}?`> }
        ) => boolean
    ) => Cond<AsViewer<S, Fs[number]>, AsRow<S, Fs[number]>, never, true>;
    rule: <C extends Cond<string, string, string, boolean>>(
        name: string,
        condition: C,
        options?: { readonly reason?: string }
    ) => Rule<NoInfer<CondViewer<C>>, NoInfer<CondRow<C>>, NoInfer<CondLoaders<C>>>;
}

const op = (operand: Operand): Op<never> => ({ operand });
const cond = (
    condition: Condition,
    code: readonly CodeRule[] = []
): Cond<never, never, never, boolean> => ({
    condition,
    code,
});
const operandOf = (value: unknown): Operand =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
        ? (value as Op<never>).operand
        : { literal: value as boolean | number | string | readonly string[] };
const codeOf = (parts: readonly Cond<string, string, string, boolean>[]): readonly CodeRule[] =>
    parts.flatMap(part => part.code);
const pair = (a: unknown, b: unknown): readonly [Operand, Operand] => [operandOf(a), operandOf(b)];

const comparison =
    (name: 'eq' | 'ge' | 'gt' | 'le' | 'lt' | 'ne') =>
    (a: unknown, b: unknown): Cond<never, never, never, boolean> =>
        cond({ [name]: pair(a, b) } as Condition);

/**
 * An object without the keys whose value is `undefined`, which count as not given.
 *
 * @param value - an object
 * @returns a copy with the keys that have a value
 */
const given = <T extends object>(value: T): T =>
    Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

/**
 * Checks a part of a schema or of a resource's rules is an object with only the keys it may have. The builder reads
 * keys by name, so any other would be dropped with nothing said, a misspelt list of deny rules included.
 *
 * @param value - the part, as written
 * @param path - JSON pointer of the part, as written
 * @param keys - keys it may have
 * @returns the part
 * @throws {LamassuPolicyError} for a value that isn't an object, or a key it may not have
 */
const checkKeys = <T extends object>(value: T, path: string, keys: readonly string[]): T => {
    if (!isObject(value)) {
        throw new LamassuPolicyError('shape', path, 'must be an object');
    }
    onlyKeys(given(value), path, keys);
    return value;
};

const ruleKinds = ['allow', 'deny'];
const viewRuleKinds = [...ruleKinds, 'boundary'];

/**
 * Builds the kit for a resource. Names are checked by the types here and again by the analyzer, so a policy built from
 * untyped code still fails closed.
 *
 * @returns the kit, each function building the closed-language node it is named for
 */
const createKit = (): Kit<SchemaInput, string> => {
    const kit = {
        col: (column: string) => op({ column }),
        after: (column: string) => op({ after: column }),
        fact: (fact: string) => op({ fact }),
        field: (fact: string, field: string) => op({ fact, field }),
        now: () => op({ context: 'now' }),
        subject: () => op({ context: 'subject' }),
        eq: comparison('eq'),
        ne: comparison('ne'),
        lt: comparison('lt'),
        le: comparison('le'),
        gt: comparison('gt'),
        ge: comparison('ge'),
        in: (element: unknown, set: unknown) => cond({ in: pair(element, set) }),
        intersects: (a: unknown, b: unknown) => cond({ intersects: pair(a, b) }),
        isNull: (value: unknown) => cond({ isNull: operandOf(value) }),
        is: (value: unknown) => cond({ eq: pair(value, true) }),
        and: (...parts: readonly Cond<string, string, string, boolean>[]) =>
            cond({ and: parts.map(part => part.condition) }, codeOf(parts)),
        or: (...parts: readonly Cond<string, string, string, boolean>[]) =>
            cond({ or: parts.map(part => part.condition) }, codeOf(parts)),
        not: (part: Cond<string, string, string, boolean>) =>
            cond({ not: part.condition }, part.code),
        constant: (isTrue: boolean) => cond({ const: isTrue }),
        visible: (view: string, via: readonly string[]) => cond({ visible: { view, via } }),
        // The declaration's and the options' own keys are kept, so the document's check refuses one it may not have
        unsafeCode: (
            name: string,
            declaration: { readonly columns: readonly string[]; readonly facts: readonly string[] },
            implementation: CodeImplementation
        ) => cond({ code: name }, [{ document: { ...given(declaration), name }, implementation }]),
        rule: (
            name: string,
            condition: Cond<string, string, string, boolean>,
            options: { readonly reason?: string } = {}
        ) => ({
            rule: { ...given(options), name, condition: condition.condition },
            code: condition.code,
        }),
    };
    return kit as unknown as Kit<SchemaInput, string>;
};

type ImmutableOf<Res> = Res extends { readonly immutable: readonly (infer C)[] }
    ? string & C
    : never;
type MutableColumnOf<Res> = Exclude<ColumnOf<Res>, ImmutableOf<Res> | KeyColumnOf<Res>>;
type ForeignKeyOf<Res> = Res extends { readonly foreignKeys: readonly (infer C)[] }
    ? string & C
    : never;
type TransitionColumnOf<Res> = {
    [C in MutableColumnOf<Res>]: ColumnsOf<Res>[C] extends 'boolean' | 'integer' | 'string'
        ? C
        : never;
}[MutableColumnOf<Res>];
type NonEmpty<T> = readonly [T, ...T[]];
/**
 * A group's name as an op lists it. It is any string, but the union with literal members keeps TypeScript from widening
 * the names written to `string` (it keeps literals only where the expected type has some), so `buildPolicy` can check
 * each against the groups declared.
 */
type GroupName = '' | (string & {});

/**
 * A write's rule set: it allows the write when an allow rule holds and no deny rule does.
 */
export interface RuleSetInput {
    readonly allow?: readonly Rule[];
    readonly deny?: readonly Rule[];
}

/**
 * What must hold once a row is written: a view of it the writer can still read, or the reason it may lose sight of it.
 *
 * @template Views - the names of the resource's views
 */
export type AfterInput<Views extends string> =
    | { readonly keepsVisible: Views }
    | { readonly mayLoseVisibility: string };

/**
 * A field group: columns an update changes together, and the rules a change to them needs. Plain `rules`, `leave` and
 * `enter` rules for a move, or a transition table over one string, integer or boolean column that isn't nullable.
 *
 * @template Res - the resource's schema
 */
export type GroupInput<Res> =
    | {
          [C in TransitionColumnOf<Res>]: {
              readonly columns: readonly [C];
              readonly transitions: NonEmpty<{
                  readonly from: ValueOf<ColumnsOf<Res>[C]>;
                  readonly to: ValueOf<ColumnsOf<Res>[C]>;
                  readonly rules: RuleSetInput;
              }>;
          };
      }[TransitionColumnOf<Res>]
    | {
          readonly columns: NonEmpty<MutableColumnOf<Res>>;
          readonly leave: RuleSetInput;
          readonly enter: RuleSetInput;
      }
    | { readonly columns: NonEmpty<MutableColumnOf<Res>>; readonly rules: RuleSetInput };

/**
 * How a resource's rows are written (SPEC.md, "Writes"). Its groups must cover every column that isn't immutable, each
 * once, and its references every foreign key: anything else is a compile error.
 *
 * @template Res - the resource's schema
 * @template Views - the names of the resource's views
 */
export interface WritesInput<Res, Views extends string> {
    /**
     * The view a writer must be allowed to write a row at all: a row it denies is not found.
     */
    readonly target: Views;
    readonly references: Readonly<Record<ForeignKeyOf<Res>, RuleSetInput>>;
    readonly groups: Readonly<Record<string, GroupInput<Res>>>;
    readonly create: { readonly rules: RuleSetInput; readonly after: AfterInput<Views> };
    /**
     * The rules every update needs, whatever it changes.
     */
    readonly update: RuleSetInput;
    readonly delete: RuleSetInput;
    /**
     * Each named update: the groups it may change.
     */
    readonly ops: Readonly<
        Record<string, { readonly groups: NonEmpty<GroupName>; readonly after: AfterInput<Views> }>
    >;
    /**
     * The key column, a foreign key, whose reference rules an upsert checks before it says whether the row exists.
     */
    readonly upsert?: { readonly scopedBy: ForeignKeyOf<Res> & KeyColumnOf<Res> };
}

/**
 * The rules of one resource: each view's allow and deny rules, and the boundary rules a service acting about a subject
 * uses in place of that view's allow rules (a view without boundary rules allows such a service nothing); and how its rows
 * are written, if they are.
 *
 * @template Views - the names of the resource's views
 * @template Res - the resource's schema
 */
export interface ResourceRules<Views extends string, Res = ResourceInput> {
    readonly writes?: WritesInput<Res, Views>;
    readonly views: Readonly<
        Partial<
            Record<
                Views,
                {
                    readonly allow?: readonly Rule[];
                    readonly deny?: readonly Rule[];
                    readonly boundary?: readonly Rule[];
                }
            >
        >
    >;
}

type ViewsOf<S, R> =
    ResourceOf<S, R> extends { readonly views: infer Vs } ? string & keyof Vs : never;

/**
 * Every resource's rules, written with its kit.
 *
 * @template S - the schema the rules are written against
 */
export type RulesInput<S extends SchemaInput> = {
    readonly [R in string & keyof S['resources']]: (
        $: Kit<S, R>
    ) => ResourceRules<ViewsOf<S, R>, ResourceOf<S, R>>;
};

type WritesOf<Out> = Out extends { readonly writes: infer W } ? W : never;
type GroupColumnsOf<G> = G extends { readonly columns: readonly (infer C)[] } ? C : never;
type CoveredBy<Gs> = { [K in keyof Gs]: GroupColumnsOf<Gs[K]> }[keyof Gs];
type InTwoGroups<Gs> = {
    [K in keyof Gs]: CoveredBy<Omit<Gs, K>> & GroupColumnsOf<Gs[K]>;
}[keyof Gs];
type OpsOf<W> = W extends { readonly ops: infer Os } ? Os : never;
type OpGroupsOf<W> = {
    [O in keyof OpsOf<W>]: OpsOf<W>[O] extends { readonly groups: readonly (infer G)[] }
        ? G
        : never;
}[keyof OpsOf<W>];

/**
 * What's wrong with a resource's writes that the types can tell: a column that isn't immutable in no group or in two,
 * or an op naming a group that isn't declared.
 *
 * @template Res - the resource's schema
 * @template W - its writes, as written
 */
type WriteProblem<Res, W> = W extends { readonly groups: infer Gs }
    ? [Exclude<MutableColumnOf<Res>, CoveredBy<Gs>>] extends [never]
        ? [InTwoGroups<Gs>] extends [never]
            ? [Exclude<OpGroupsOf<W>, keyof Gs>] extends [never]
                ? never
                : `an op names group ${string & Exclude<OpGroupsOf<W>, keyof Gs>}, which isn't declared`
            : `column ${string & InTwoGroups<Gs>} is in two groups`
        : `column ${string & Exclude<MutableColumnOf<Res>, CoveredBy<Gs>>} isn't immutable, so it must be in a group`
    : never;

type ViewRulesOf<Out> = Out extends { readonly views: infer Vs } ? Vs : never;
type MemberOf<T, K extends string> = T extends Readonly<Record<K, infer V>> ? V : never;
type GroupsOf<W> = MemberOf<W, 'groups'>;
type TransitionOf<G> =
    MemberOf<G, 'transitions'> extends infer Ts
        ? Ts extends readonly (infer T)[]
            ? T
            : never
        : never;
type NotIn<Extra extends string, Where extends string> = `${Where} may not have ${Extra}`;
type ExtraRuleKind<RuleSet> = OtherKeys<RuleSet, 'allow' | 'deny'>;
type ValuesOf<T> = T extends unknown ? T[keyof T] : never;

/**
 * The keys of a group that its form may not have: a group has `rules`, or `leave` and `enter`, or `transitions`.
 *
 * @template G - the group, as written
 */
type ExtraGroupKey<G> = G extends { readonly transitions: unknown }
    ? OtherKeys<G, 'columns' | 'transitions'>
    : G extends { readonly rules: unknown }
      ? OtherKeys<G, 'columns' | 'rules'>
      : OtherKeys<G, 'columns' | 'enter' | 'leave'>;

/**
 * The keys a resource's rules have and may not, each with where it is. The builder refuses them too.
 *
 * @template Views - the names of the resource's views
 * @template Out - the resource's rules, as written
 */
type KeyProblem<Views extends string, Out> =
    | NotIn<ExtraGroupKey<ValuesOf<GroupsOf<WritesOf<Out>>>>, 'a group of this form'>
    | NotIn<
          ExtraRuleKind<
              | MemberOf<MemberOf<WritesOf<Out>, 'create'>, 'rules'>
              | MemberOf<TransitionOf<ValuesOf<GroupsOf<WritesOf<Out>>>>, 'rules'>
              | MemberOf<ValuesOf<GroupsOf<WritesOf<Out>>>, 'enter' | 'leave'>
              | MemberOf<ValuesOf<GroupsOf<WritesOf<Out>>>, 'rules'>
              | MemberOf<WritesOf<Out>, 'delete'>
              | MemberOf<WritesOf<Out>, 'update'>
              | ValuesOf<MemberOf<WritesOf<Out>, 'references'>>
          >,
          'a rule set of writes'
      >
    | NotIn<OtherKeys<MemberOf<WritesOf<Out>, 'create'>, 'after' | 'rules'>, 'writes.create'>
    | NotIn<OtherKeys<Out, 'views' | 'writes'>, 'the rules'>
    | NotIn<
          OtherKeys<TransitionOf<ValuesOf<GroupsOf<WritesOf<Out>>>>, 'from' | 'rules' | 'to'>,
          'a transition'
      >
    | NotIn<OtherKeys<ValuesOf<OpsOf<WritesOf<Out>>>, 'after' | 'groups'>, 'an op of writes'>
    | NotIn<OtherKeys<ValuesOf<ViewRulesOf<Out>>, 'allow' | 'boundary' | 'deny'>, 'a view'>
    | NotIn<OtherKeys<ViewRulesOf<Out>, Views>, 'views'>
    | NotIn<
          OtherKeys<
              WritesOf<Out>,
              'create' | 'delete' | 'groups' | 'ops' | 'references' | 'target' | 'update' | 'upsert'
          >,
          'writes'
      >;

/**
 * Narrows each resource's rules so a mistake in its writes the types can tell, or a key they may not have, is a compile
 * error on the rules.
 *
 * @template S - the schema the rules are written against
 * @template Rs - the rules as written
 */
export type CheckRules<S extends SchemaInput, Rs> = {
    readonly [R in keyof Rs]: R extends keyof S['resources']
        ? Rs[R] extends (...args: never[]) => infer Out
            ? [KeyProblem<ViewsOf<S, R>, Out>] extends [never]
                ? [WriteProblem<ResourceOf<S, R>, WritesOf<Out>>] extends [never]
                    ? unknown
                    : { readonly writesProblem: WriteProblem<ResourceOf<S, R>, WritesOf<Out>> }
                : { readonly unknownKey: KeyProblem<ViewsOf<S, R>, Out> }
            : unknown
        : `the schema has no resource ${string & R}`;
};

type DenyRules<Rs> = Rs extends { readonly views: infer Vs }
    ? {
          [V in keyof Vs]: Vs[V] extends { readonly deny: readonly (infer D)[] } ? D : never;
      }[keyof Vs]
    : never;
type DenyOf<RuleSet> = RuleSet extends { readonly deny: readonly (infer D)[] } ? D : never;
type SetsOfGroup<G> = G extends { readonly rules: infer X }
    ? X
    : G extends { readonly leave: infer L; readonly enter: infer E }
      ? E | L
      : G extends { readonly transitions: readonly (infer T)[] }
        ? T extends { readonly rules: infer X }
            ? X
            : never
        : never;
type WriteSets<W> = W extends {
    readonly references: infer Refs;
    readonly groups: infer Gs;
    readonly create: { readonly rules: infer C };
    readonly update: infer U;
    readonly delete: infer D;
}
    ? C | D | Refs[keyof Refs] | SetsOfGroup<Gs[keyof Gs]> | U
    : never;
type AllDenyRules<Out> = DenyOf<WriteSets<WritesOf<Out>>> | DenyRules<Out>;
type WritesTypes<Out> = [WritesOf<Out>] extends [never]
    ? null
    : {
          readonly ops: {
              readonly [O in keyof OpsOf<WritesOf<Out>>]: OpsOf<WritesOf<Out>>[O] extends {
                  readonly groups: readonly (infer G)[];
              }
                  ? WritesOf<Out> extends { readonly groups: infer Gs }
                      ? string & GroupColumnsOf<Gs[G & keyof Gs]>
                      : never
                  : never;
          };
          readonly upsert: WritesOf<Out> extends { readonly upsert: object } ? true : false;
      };
type RuleViewer<X> = X extends Rule<infer V> ? V : never;
type RuleRow<X> = X extends Rule<string, infer F> ? F : never;
type RuleLoaders<X> = X extends Rule<string, string, infer L> ? L : never;

/**
 * Everything the types know about a built policy, by resource: what `createGate` and the loaders are typed from.
 */
export interface PolicyTypes {
    readonly subject: number | string;
    readonly viewerFacts: Readonly<Record<string, unknown>>;
    readonly requiredViewerFacts: string;
    readonly resources: Readonly<
        Record<
            string,
            {
                readonly row: Readonly<Record<string, unknown>>;
                readonly input: Readonly<Record<string, unknown>>;
                readonly key: string;
                readonly facts: Readonly<
                    Record<string, { readonly key: string; readonly value: unknown }>
                >;
                readonly views: Readonly<Record<string, string>>;
                readonly requiredFacts: string;
                readonly requiredLoaders: string;
                /**
                 * `null` for a resource without writes; otherwise the columns each named update may change, and
                 * whether it has upserts.
                 */
                readonly writes: {
                    readonly ops: Readonly<Record<string, string>>;
                    readonly upsert: boolean;
                } | null;
            }
        >
    >;
}

type FactKey<K> = K extends string ? K : K extends readonly (infer E)[] ? string & E : never;
type ViewColumns<Res> = Res extends { readonly views: infer Vs }
    ? { readonly [V in keyof Vs]: Vs[V] extends readonly (infer C)[] ? string & C : never }
    : never;

/**
 * The types of a policy built from schema `S` and rules `Rs`. Computed per resource, so one resource's facts or views
 * never leak into another's (a `keyof` over a union keeps only the shared keys).
 *
 * @template S - the schema the policy is built from
 * @template Rs - the rules written against the schema
 */
export interface TypesOf<S extends SchemaInput, Rs> {
    readonly subject: ValueOf<S['subject']>;
    readonly viewerFacts: { readonly [N in keyof ViewerFacts<S>]: FactInputOf<ViewerFacts<S>[N]> };
    readonly requiredViewerFacts: {
        [R in keyof Rs]: Rs[R] extends (...args: never[]) => infer Out
            ? RuleViewer<AllDenyRules<Out>>
            : never;
    }[keyof Rs];
    readonly resources: {
        readonly [R in keyof S['resources']]: {
            readonly row: RowOf<S['resources'][R]>;
            readonly input: InputRowOf<S['resources'][R]>;
            readonly key: KeyColumnOf<S['resources'][R]>;
            readonly facts: {
                readonly [N in keyof RowFactsOf<S['resources'][R]>]: {
                    readonly key: FactKey<
                        RowFactsOf<S['resources'][R]>[N] extends { readonly key: infer K }
                            ? K
                            : never
                    >;
                    readonly value: FactInputOf<FactTypeOf<S, R, N>>;
                };
            };
            readonly views: ViewColumns<S['resources'][R]>;
            readonly requiredFacts: R extends keyof Rs
                ? Rs[R] extends (...args: never[]) => infer Out
                    ? RuleRow<AllDenyRules<Out>>
                    : never
                : never;
            readonly requiredLoaders: {
                [Q in keyof Rs]: Rs[Q] extends (...args: never[]) => infer Out
                    ? RuleLoaders<AllDenyRules<Out>>
                    : never;
            }[keyof Rs] extends infer L
                ? R extends L
                    ? 'load'
                    : never
                : never;
            readonly writes: R extends keyof Rs
                ? Rs[R] extends (...args: never[]) => infer Out
                    ? WritesTypes<Out>
                    : null
                : null;
        };
    };
}

/**
 * The types of a built policy, for typing code around it (a loader, a fixture).
 *
 * @template P - a policy, or anything else (which yields `never`)
 */
export type TypesOfPolicy<P> = P extends Policy<infer T> ? T : never;

/**
 * Declares a schema, checking its column names.
 *
 * @param schema - subject type, viewer facts and resources
 * @returns `schema`, typed exactly
 */
export const defineSchema = <const S extends SchemaInput>(schema: CheckSchema<S> & S): S => schema;

const toList = (value: OneOrMany<string>): readonly string[] =>
    typeof value === 'string' ? [value] : value;

/**
 * A resource's writes as the builder reads them at run time, whatever the types checked.
 */
interface LooseWrites {
    readonly target: string;
    readonly references: Readonly<Record<string, RuleSetInput>>;
    readonly groups: Readonly<
        Record<
            string,
            | {
                  readonly columns: readonly string[];
                  readonly leave: RuleSetInput;
                  readonly enter: RuleSetInput;
              }
            | { readonly columns: readonly string[]; readonly rules: RuleSetInput }
            | {
                  readonly columns: readonly string[];
                  readonly transitions: readonly {
                      readonly from: boolean | number | string;
                      readonly to: boolean | number | string;
                      readonly rules: RuleSetInput;
                  }[];
              }
        >
    >;
    readonly create: { readonly rules: RuleSetInput; readonly after: AfterInput<string> };
    readonly update: RuleSetInput;
    readonly delete: RuleSetInput;
    readonly ops: Readonly<
        Record<string, { readonly groups: readonly string[]; readonly after: AfterInput<string> }>
    >;
    readonly upsert?: { readonly scopedBy: string };
}

/**
 * Builds a resource's writes document from its writes as written, checking its references name exactly its foreign
 * keys (the types check it too, but a policy built from untyped code must still fail closed).
 *
 * @param name - the resource's name
 * @param resource - its schema
 * @param writes - its writes, as written with the kit
 * @param collectCode - takes a list of rules to their documents, gathering their code rules
 * @returns the document `definePolicy` checks
 * @throws {LamassuPolicyError} for a foreign key without reference rules, or reference rules on another column
 */
const writesDocument = (
    name: string,
    resource: ResourceInput,
    writes: LooseWrites,
    collectCode: (list: readonly Rule[] | undefined) => RuleDocument[]
): WritesDocument => {
    const at = `/resources/${token(name)}/writes`;
    checkKeys(writes, at, [
        'target',
        'references',
        'groups',
        'create',
        'update',
        'delete',
        'ops',
        'upsert',
    ]);
    const ruleSet = (set: RuleSetInput, path: string): RuleSetDocument => {
        checkKeys(set, path, ruleKinds);
        return { allow: collectCode(set.allow), deny: collectCode(set.deny) };
    };
    const foreignKeys = new Set(resource.foreignKeys);
    const referenced = Object.keys(writes.references);
    const unreferenced = [...foreignKeys].find(column => !referenced.includes(column));
    if (unreferenced !== undefined) {
        throw new LamassuPolicyError(
            'meaning',
            `/resources/${name}/writes/references`,
            `foreign key ${unreferenced} needs reference rules`
        );
    }
    const stray = referenced.find(column => !foreignKeys.has(column));
    if (stray !== undefined) {
        throw new LamassuPolicyError(
            'meaning',
            `/resources/${name}/writes/references`,
            `${stray} isn't one of ${name}'s foreignKeys, so it has no reference rules`
        );
    }
    const group = (input: LooseWrites['groups'][string], path: string): GroupDocument => {
        // One form each: the keys of another are refused, since its rules would decide nothing
        if ('transitions' in input) {
            checkKeys(input, path, ['columns', 'transitions']);
            return {
                columns: input.columns,
                transitions: input.transitions.map((transition, index) => {
                    const step = `${path}/transitions/${index}`;
                    checkKeys(transition, step, ['from', 'to', 'rules']);
                    return {
                        from: transition.from,
                        to: transition.to,
                        rules: ruleSet(transition.rules, `${step}/rules`),
                    };
                }),
            };
        }
        if ('rules' in input) {
            checkKeys(input, path, ['columns', 'rules']);
            return { columns: input.columns, rules: ruleSet(input.rules, `${path}/rules`) };
        }
        checkKeys(input, path, ['columns', 'leave', 'enter']);
        return {
            columns: input.columns,
            leave: ruleSet(input.leave, `${path}/leave`),
            enter: ruleSet(input.enter, `${path}/enter`),
        };
    };
    checkKeys(writes.create, `${at}/create`, ['rules', 'after']);
    return {
        target: writes.target,
        references: Object.fromEntries(
            Object.entries(writes.references).map(([column, set]) => [
                column,
                ruleSet(set, `${at}/references/${token(column)}`),
            ])
        ),
        groups: Object.fromEntries(
            Object.entries(writes.groups).map(([groupName, input]) => [
                groupName,
                group(input, `${at}/groups/${token(groupName)}`),
            ])
        ),
        create: {
            rules: ruleSet(writes.create.rules, `${at}/create/rules`),
            after: writes.create.after,
        },
        update: ruleSet(writes.update, `${at}/update`),
        delete: ruleSet(writes.delete, `${at}/delete`),
        ops: Object.fromEntries(
            Object.entries(writes.ops).map(([opName, input]) => {
                checkKeys(input, `${at}/ops/${token(opName)}`, ['groups', 'after']);
                return [opName, { groups: input.groups, after: input.after }];
            })
        ),
        ...(writes.upsert !== undefined && { upsert: writes.upsert }),
    };
};

/**
 * Builds a policy from a schema and each resource's rules, written with the typed kit, and checks and compiles it as
 * `definePolicy` does. Its `document` is the same plain data an imported spec file holds.
 *
 * @param schema - from `defineSchema`
 * @param rules - each resource's rules
 * @returns the policy, typed by the schema and rules
 * @throws {LamassuPolicyError} when the rules don't make a valid policy, or the schema or rules have a key they may not
 */
export const buildPolicy = <const S extends SchemaInput, const Rs extends RulesInput<S>>(
    schema: S,
    rules: CheckRules<S, NoInfer<Rs>> & Rs
): Policy<TypesOf<S, Rs> extends infer T extends PolicyTypes ? T : never> => {
    checkKeys(schema, '', ['subject', 'facts', 'resources']);
    checkKeys(rules, '/resources', Object.keys(schema.resources));
    const kit = createKit();
    const code: Record<string, Record<string, CodeImplementation>> = {};
    const resources: Record<string, ResourceDocument> = {};
    for (const [name, resource] of Object.entries(schema.resources)) {
        const at = `/resources/${token(name)}`;
        checkKeys(resource, at, ['key', 'columns', 'immutable', 'foreignKeys', 'facts', 'views']);
        const build = own(rules, name) as
            | (($: Kit<SchemaInput, string>) => ResourceRules<string>)
            | undefined;
        const written: ResourceRules<string> = build === undefined ? { views: {} } : build(kit);
        checkKeys(written, at, ['views', 'writes']);
        checkKeys(written.views, `${at}/views`, Object.keys(resource.views));
        const codeRules = new Map<string, CodeRule>();
        const collectCode = (list: readonly Rule[] | undefined): RuleDocument[] =>
            (list ?? []).map(rule => {
                for (const codeRule of rule.code) {
                    const known = codeRules.get(codeRule.document.name);
                    if (known !== undefined && !isSameCode(known, codeRule)) {
                        throw new LamassuPolicyError(
                            'meaning',
                            `/resources/${name}/code`,
                            `two code rules are named "${codeRule.document.name}"`
                        );
                    }
                    codeRules.set(codeRule.document.name, codeRule);
                }
                return rule.rule;
            });
        const views = Object.fromEntries(
            Object.entries(resource.views).map(([view, columns]) => {
                const viewRules = own(written.views, view) as
                    | {
                          allow?: readonly Rule[];
                          deny?: readonly Rule[];
                          boundary?: readonly Rule[];
                      }
                    | undefined;
                if (viewRules !== undefined) {
                    checkKeys(viewRules, `${at}/views/${token(view)}`, viewRuleKinds);
                }
                return [
                    view,
                    {
                        columns,
                        allow: collectCode(viewRules?.allow),
                        deny: collectCode(viewRules?.deny),
                        boundary: collectCode(viewRules?.boundary),
                    },
                ];
            })
        );
        const writes =
            written.writes === undefined
                ? {}
                : {
                      writes: writesDocument(name, resource, written.writes, collectCode),
                  };
        resources[name] = {
            ...writes,
            key: toList(resource.key),
            columns: resource.columns,
            immutable: resource.immutable ?? [],
            facts: Object.entries(resource.facts ?? {}).map(([fact, declaration]) => {
                checkKeys(declaration, `${at}/facts/${token(fact)}`, ['key', 'type', 'relation']);
                return {
                    name: fact,
                    key: toList(declaration.key),
                    type: declaration.type,
                    ...(declaration.relation !== undefined && { relation: declaration.relation }),
                };
            }),
            code: codeRules
                .values()
                .map(codeRule => codeRule.document)
                .toArray(),
            views,
        };
        if (codeRules.size > 0) {
            code[name] = Object.fromEntries(
                [...codeRules].map(([codeName, codeRule]) => [codeName, codeRule.implementation])
            );
        }
    }
    return compilePolicy(
        {
            lamassu: '0.3',
            subject: schema.subject,
            facts: Object.entries(schema.facts ?? {}).map(([fact, type]) => ({ name: fact, type })),
            resources,
        },
        code
    );
};
