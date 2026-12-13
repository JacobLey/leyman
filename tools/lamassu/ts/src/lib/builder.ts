import type { CodeImplementation } from '#internal/lib/analyze.js';
import type {
    CodeDocument,
    Condition,
    FactRelation,
    Operand,
    RecordType,
    ResourceDocument,
    RuleDocument,
    ValueTypeName,
} from '#internal/lib/document.js';
import type { Policy } from '#internal/lib/policy.js';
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
 * Narrows a schema so a column name that doesn't exist is a compile error where it is written.
 *
 * @template S - the schema being checked, as written by the caller
 */
export type CheckSchema<S> = S extends { readonly resources: infer Resources }
    ? {
          readonly resources: {
              readonly [R in keyof Resources]: {
                  readonly key: OneOrMany<ColumnOf<Resources[R]>>;
                  readonly immutable?: readonly ColumnOf<Resources[R]>[];
                  readonly facts?: {
                      readonly [F in keyof FactsOf<Resources[R]>]: {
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
 * The TypeScript type of a fact's value, as its loader returns it.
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
        ? number | Date
        : BaseValue<B>;

/**
 * The TypeScript type of a column as a row hands it to the gate: besides its value type, a `bigint` for an integer
 * (and in a set of them) and a `Date` for a timestamp, as ORMs and drivers return them. The gate decides on the value,
 * and returns the row as it was handed in.
 *
 * @template T - a column type name, optionally ending in `?` for nullable
 */
export type InputValueOf<T> = T extends `${infer B}?` ? BaseInput<B> | null : BaseInput<T>;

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
 * A rule: a name, a condition and an optional reason code, placed in a view's `allow`, `deny` or `near` list.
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
 * Builds the kit for a resource. Names are checked by the types here and again by the analyzer, so a policy built from
 * untyped code still fails closed.
 *
 * @returns the kit, each function building the closed-language node it is named for
 */
const createKit = (): Kit<SchemaInput, string> => {
    const kit = {
        col: (column: string) => op({ column }),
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
        unsafeCode: (
            name: string,
            declaration: { readonly columns: readonly string[]; readonly facts: readonly string[] },
            implementation: CodeImplementation
        ) =>
            cond({ code: name }, [
                {
                    document: { name, columns: declaration.columns, facts: declaration.facts },
                    implementation,
                },
            ]),
        rule: (
            name: string,
            condition: Cond<string, string, string, boolean>,
            options: { readonly reason?: string } = {}
        ) => ({
            rule: {
                name,
                condition: condition.condition,
                ...(options.reason !== undefined && { reason: options.reason }),
            },
            code: condition.code,
        }),
    };
    return kit as unknown as Kit<SchemaInput, string>;
};

/**
 * The rules of one resource: each view's allow and deny rules, and the near rules a service acting about a subject
 * uses in place of that view's allow rules (a view without near rules allows such a service nothing).
 *
 * @template Views - the names of the resource's views
 */
export interface ResourceRules<Views extends string> {
    readonly views: Readonly<
        Partial<
            Record<
                Views,
                {
                    readonly allow?: readonly Rule[];
                    readonly deny?: readonly Rule[];
                    readonly near?: readonly Rule[];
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
    readonly [R in string & keyof S['resources']]: ($: Kit<S, R>) => ResourceRules<ViewsOf<S, R>>;
};

type DenyRules<Rs> = Rs extends { readonly views: infer Vs }
    ? {
          [V in keyof Vs]: Vs[V] extends { readonly deny: readonly (infer D)[] } ? D : never;
      }[keyof Vs]
    : never;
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
    readonly viewerFacts: { readonly [N in keyof ViewerFacts<S>]: FactValueOf<ViewerFacts<S>[N]> };
    readonly requiredViewerFacts: {
        [R in keyof Rs]: Rs[R] extends (...args: never[]) => infer Out
            ? RuleViewer<DenyRules<Out>>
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
                    readonly value: FactValueOf<FactTypeOf<S, R, N>>;
                };
            };
            readonly views: ViewColumns<S['resources'][R]>;
            readonly requiredFacts: R extends keyof Rs
                ? Rs[R] extends (...args: never[]) => infer Out
                    ? RuleRow<DenyRules<Out>>
                    : never
                : never;
            readonly requiredLoaders: {
                [Q in keyof Rs]: Rs[Q] extends (...args: never[]) => infer Out
                    ? RuleLoaders<DenyRules<Out>>
                    : never;
            }[keyof Rs] extends infer L
                ? R extends L
                    ? 'load'
                    : never
                : never;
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
 * Builds a policy from a schema and each resource's rules, written with the typed kit, and checks and compiles it as
 * `definePolicy` does. Its `document` is the same plain data an imported spec file holds.
 *
 * @param schema - from `defineSchema`
 * @param rules - each resource's rules
 * @returns the policy, typed by the schema and rules
 * @throws {LamassuPolicyError} when the rules don't make a valid policy
 */
export const buildPolicy = <const S extends SchemaInput, const Rs extends RulesInput<S>>(
    schema: S,
    rules: Rs
): Policy<TypesOf<S, Rs> extends infer T extends PolicyTypes ? T : never> => {
    const kit = createKit();
    const code: Record<string, Record<string, CodeImplementation>> = {};
    const resources: Record<string, ResourceDocument> = {};
    for (const [name, resource] of Object.entries(schema.resources)) {
        const build = own(rules, name) as
            | (($: Kit<SchemaInput, string>) => ResourceRules<string>)
            | undefined;
        const written: ResourceRules<string> = build === undefined ? { views: {} } : build(kit);
        const codeRules = new Map<string, CodeRule>();
        const collectCode = (list: readonly Rule[] | undefined): RuleDocument[] =>
            (list ?? []).map(rule => {
                for (const codeRule of rule.code) {
                    const known = codeRules.get(codeRule.document.name);
                    if (known !== undefined && known.implementation !== codeRule.implementation) {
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
                          near?: readonly Rule[];
                      }
                    | undefined;
                return [
                    view,
                    {
                        columns,
                        allow: collectCode(viewRules?.allow),
                        deny: collectCode(viewRules?.deny),
                        near: collectCode(viewRules?.near),
                    },
                ];
            })
        );
        resources[name] = {
            key: toList(resource.key),
            columns: resource.columns,
            immutable: resource.immutable ?? [],
            facts: Object.entries(resource.facts ?? {}).map(([fact, declaration]) => ({
                name: fact,
                key: toList(declaration.key),
                type: declaration.type,
                ...(declaration.relation !== undefined && { relation: declaration.relation }),
            })),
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
            lamassu: '0.1',
            subject: schema.subject,
            facts: Object.entries(schema.facts ?? {}).map(([fact, type]) => ({ name: fact, type })),
            resources,
        },
        code
    );
};
