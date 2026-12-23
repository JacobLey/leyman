/**
 * The policy documents drawn here, and what a gate is given beside them, as
 * [SPEC.md](https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md) defines them. They are declared here
 * because lamassu's own tests depend on this package, so it can't depend on lamassu. A test that hands them to lamassu
 * fails to compile when the two differ.
 */

export type ScalarTypeName = 'boolean' | 'integer' | 'string' | 'timestamp';

type SetTypeName = 'set<integer>' | 'set<string>';

export type BaseTypeName = ScalarTypeName | SetTypeName;

export type ValueTypeName = `${BaseTypeName}?` | BaseTypeName;

export interface RecordType {
    readonly fields: Readonly<Record<string, ValueTypeName>>;
    readonly nullable: boolean;
}

export type FactType = RecordType | ValueTypeName;

export type Operand =
    | { readonly after: string }
    | { readonly column: string }
    | { readonly context: 'now' | 'subject' }
    | { readonly fact: string; readonly field?: string }
    | { readonly literal: boolean | number | string | readonly number[] | readonly string[] };

type Pair = readonly [Operand, Operand];

export type Condition =
    | { readonly and: readonly Condition[] }
    | { readonly code: string }
    | { readonly const: boolean }
    | { readonly eq: Pair }
    | { readonly ge: Pair }
    | { readonly gt: Pair }
    | { readonly in: Pair }
    | { readonly intersects: Pair }
    | { readonly isNull: Operand }
    | { readonly le: Pair }
    | { readonly lt: Pair }
    | { readonly ne: Pair }
    | { readonly not: Condition }
    | { readonly or: readonly Condition[] }
    | { readonly visible: { readonly view: string; readonly via: readonly string[] } };

export interface RuleDocument {
    readonly name: string;
    readonly condition: Condition;
    readonly reason?: string;
}

export interface ViewDocument {
    readonly columns: readonly string[];
    readonly allow: readonly RuleDocument[];
    readonly deny: readonly RuleDocument[];
    readonly boundary: readonly RuleDocument[];
}

export interface ViewerFactDocument {
    readonly name: string;
    readonly type: FactType;
}

export interface RowFactDocument {
    readonly name: string;
    readonly key: readonly string[];
    readonly type: FactType;
    readonly relation?: 'key' | 'keyAndSubject';
}

export interface CodeDocument {
    readonly name: string;
    readonly columns: readonly string[];
    readonly facts: readonly string[];
}

export interface RuleSetDocument {
    readonly allow: readonly RuleDocument[];
    readonly deny: readonly RuleDocument[];
}

export type AfterDocument =
    | { readonly keepsVisible: string }
    | { readonly mayLoseVisibility: string };

export interface TransitionDocument {
    readonly from: boolean | number | string;
    readonly to: boolean | number | string;
    readonly rules: RuleSetDocument;
}

export type GroupDocument =
    | {
          readonly columns: readonly string[];
          readonly leave: RuleSetDocument;
          readonly enter: RuleSetDocument;
      }
    | { readonly columns: readonly string[]; readonly rules: RuleSetDocument }
    | { readonly columns: readonly string[]; readonly transitions: readonly TransitionDocument[] };

export interface WritesDocument {
    readonly target: string;
    readonly references: Readonly<Record<string, RuleSetDocument>>;
    readonly groups: Readonly<Record<string, GroupDocument>>;
    readonly create: { readonly rules: RuleSetDocument; readonly after: AfterDocument };
    readonly update: RuleSetDocument;
    readonly delete: RuleSetDocument;
    readonly ops: Readonly<
        Record<string, { readonly groups: readonly string[]; readonly after: AfterDocument }>
    >;
    readonly upsert?: { readonly scopedBy: string };
}

export interface ResourceDocument {
    readonly key: readonly string[];
    readonly columns: Readonly<Record<string, ValueTypeName>>;
    readonly immutable: readonly string[];
    readonly facts: readonly RowFactDocument[];
    readonly code: readonly CodeDocument[];
    readonly views: Readonly<Record<string, ViewDocument>>;
    readonly writes?: WritesDocument;
}

export interface PolicyDocument {
    readonly lamassu: '0.3';
    readonly subject: 'integer' | 'string';
    readonly facts: readonly ViewerFactDocument[];
    readonly resources: Readonly<Record<string, ResourceDocument>>;
}

/**
 * Who asks. A scope lists views (`resource.view`) and write ops (`resource.op`).
 */
export type Principal =
    | {
          readonly kind: 'delegated';
          readonly user: number | string;
          readonly agent: string;
          readonly scope: readonly string[];
      }
    | {
          readonly kind: 'service';
          readonly name: string;
          readonly about: number | string;
          readonly scope: readonly string[];
      }
    | {
          readonly kind: 'unbounded-service';
          readonly name: string;
          readonly reason: string;
          readonly scope: readonly string[];
      }
    | { readonly kind: 'user'; readonly id: number | string };

export type Row = Readonly<Record<string, unknown>>;

/**
 * What the loaders of a policy answer from.
 */
export interface World {
    readonly facts: Readonly<Record<string, unknown>>;
    readonly resources: Readonly<
        Record<
            string,
            {
                readonly rows: readonly Row[];
                readonly facts: Readonly<
                    Record<string, readonly { readonly key: Row; readonly value: unknown }[]>
                >;
            }
        >
    >;
}
