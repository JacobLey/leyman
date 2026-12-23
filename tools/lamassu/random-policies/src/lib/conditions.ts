/* eslint-disable @typescript-eslint/no-magic-numbers -- How often each part is drawn, out of 100, and how many there are */
import type { Random } from '@leyman/seeded-random';
import type {
    BaseTypeName,
    Condition,
    Operand,
    PolicyDocument,
    ResourceDocument,
    RowFactDocument,
    RuleDocument,
    ValueTypeName,
} from './document.js';
import type { Values } from './values.js';
import { baseOf, elementOf, isNullable } from './values.js';

export const baseTypes = [
    'string',
    'integer',
    'boolean',
    'timestamp',
    'set<string>',
    'set<integer>',
] as const satisfies readonly BaseTypeName[];

/**
 * What the rules of a policy read, drawn before any of them.
 */
export interface Schema extends Pick<PolicyDocument, 'facts' | 'subject'> {
    readonly resources: Readonly<Record<string, Omit<ResourceDocument, 'views' | 'writes'>>>;
}

/**
 * Whose rule it is, and what it sees.
 */
export interface RuleContext {
    readonly resource: string;
    /**
     * Whether the rule sees the row an update would leave, beside the one there is.
     */
    readonly seesChange?: boolean;
}

interface TypedOperand {
    readonly operand: Operand;
    readonly type: ValueTypeName;
}

interface Readable {
    readonly values: readonly TypedOperand[];
    /**
     * What `isNull` takes: a nullable value, or a whole record.
     */
    readonly nullable: readonly Operand[];
}

/**
 * Lists what a rule may read.
 *
 * @param schema - of the policy
 * @param context - whose rule it is
 * @param context.resource - its resource
 * @param context.seesChange - whether it reads the row an update leaves
 * @returns every operand but literals
 */
const readableBy = (schema: Schema, { resource, seesChange = false }: RuleContext): Readable => {
    const { columns, facts } = schema.resources[resource]!;
    const allFacts = [...schema.facts, ...facts];
    const values = [
        ...Object.entries(columns).flatMap(([column, type]): TypedOperand[] => [
            { type, operand: { column } },
            ...(seesChange ? [{ type, operand: { after: column } }] : []),
        ]),
        ...allFacts.flatMap(({ name: fact, type }): TypedOperand[] =>
            typeof type === 'string'
                ? [{ type, operand: { fact } }]
                : Object.entries(type.fields).map(([field, fieldType]) => ({
                      type: type.nullable ? `${baseOf(fieldType)}?` : fieldType,
                      operand: { fact, field },
                  }))
        ),
        { type: 'timestamp', operand: { context: 'now' } },
        { type: `${schema.subject}?`, operand: { context: 'subject' } },
    ] satisfies TypedOperand[];
    return {
        values,
        nullable: [
            ...values.filter(({ type }) => isNullable(type)).map(({ operand }) => operand),
            ...allFacts
                .filter(({ type }) => typeof type === 'object' && type.nullable)
                .map(({ name }) => ({ fact: name })),
        ],
    };
};

/**
 * Draws conditions that type-check over a schema, and that delegate only to views it was told of, so none go round.
 */
export class Conditions {
    readonly #random: Random;
    readonly #values: Values;
    readonly #schema: Schema;
    readonly #targets: { readonly resource: string; readonly view: string }[] = [];
    readonly #readable = new Map<string, Readable>();

    public constructor(random: Random, values: Values, schema: Schema) {
        this.#random = random;
        this.#values = values;
        this.#schema = schema;
    }

    /**
     * Lets the conditions drawn after this delegate to a view whose own rules are all drawn.
     *
     * @param resource - the view's
     * @param view - its name
     */
    public allowDelegation(resource: string, view: string): void {
        this.#targets.push({ resource, view });
    }

    /**
     * Draws a condition.
     *
     * @param context - whose rule it is for, and what that reads
     * @param depth - how many levels of `and`, `or` and `not` it may have
     * @returns a condition that type-checks
     */
    public condition(context: RuleContext, depth: number): Condition {
        const random = this.#random;
        if (depth === 0 || random.chance(55)) {
            return this.#leaf(context);
        }
        const part = (): Condition => this.condition(context, depth - 1);
        return random.pick<() => Condition>([
            () => ({ not: part() }),
            () => ({ and: random.several(1, 3, part) }),
            () => ({ or: random.several(1, 3, part) }),
        ])();
    }

    /**
     * Draws a list of rules.
     *
     * @param context - whose they are
     * @param kind - what their names start with
     * @param most - how many there may be
     * @param depth - as `condition` takes it
     * @returns the rules, possibly none
     */
    public rules(
        context: RuleContext,
        kind: string,
        most: number,
        depth: number
    ): readonly RuleDocument[] {
        return this.#random.several(0, most, index => ({
            name: `${kind}${index}`,
            condition: this.condition(context, depth),
            ...(this.#random.chance(20) && { reason: `why-${index}` }),
        }));
    }

    #leaf(context: RuleContext): Condition {
        const random = this.#random;
        const { facts, code } = this.#schema.resources[context.resource]!;
        const kind = random.below(20);
        if (kind < 5 && this.#targets.length > 0) {
            return this.#delegation(context.resource);
        }
        if (kind === 5) {
            return { const: random.chance(50) };
        }
        if (kind === 6 && code.length > 0) {
            return { code: random.pick(code).name };
        }
        if (kind < 10) {
            return { isNull: random.pick(this.#read(context).nullable) };
        }
        const flags = facts.filter(({ type }) => type === 'boolean');
        if (kind < 15 && flags.length > 1) {
            // Two row facts in one comparison, which a scope reads together
            const [a, b] = random.shuffle(flags) as [RowFactDocument, RowFactDocument];
            const pair = [{ fact: a.name }, { fact: b.name }] as const;
            return random.chance(50) ? { eq: pair } : { ne: pair };
        }
        return this.#comparison(context);
    }

    #read(context: RuleContext): Readable {
        const id = JSON.stringify(context);
        const readable = this.#readable.get(id) ?? readableBy(this.#schema, context);
        this.#readable.set(id, readable);
        return readable;
    }

    /**
     * Delegates to a view, by columns that can hold its resource's key: each resource has two of each type of key.
     *
     * @param resourceName - whose rule it is
     * @returns the condition
     */
    #delegation(resourceName: string): Condition {
        const random = this.#random;
        const { resource, view } = random.pick(this.#targets);
        const { columns } = this.#schema.resources[resourceName]!;
        const target = this.#schema.resources[resource]!;
        const via: string[] = [];
        for (const key of target.key) {
            const fitting = Object.keys(columns).filter(
                column => !via.includes(column) && baseOf(columns[column]!) === target.columns[key]
            );
            // Often to the same row, which needs no load
            const isSame = resource === resourceName && fitting.includes(key) && random.chance(40);
            via.push(isSame ? key : random.pick(fitting));
        }
        return { visible: { view: `${resource}.${view}`, via } };
    }

    #comparison(context: RuleContext): Condition {
        const random = this.#random;
        const { values } = this.#read(context);
        const literal = (type: BaseTypeName): Operand => ({ literal: this.#values.literal(type) });
        const operandOf = (type: BaseTypeName): Operand => {
            const fitting = values.filter(value => baseOf(value.type) === type);
            return fitting.length === 0 || random.chance(20)
                ? literal(type)
                : random.pick(fitting).operand;
        };
        const read = random.pick(values);
        const type = random.chance(15) ? random.pick(baseTypes) : baseOf(read.type);
        const left = type === baseOf(read.type) ? read.operand : literal(type);
        const element = elementOf(type);
        if (element !== null) {
            return random.chance(50)
                ? { intersects: [left, operandOf(type)] }
                : { in: [operandOf(element), left] };
        }
        const pair = [left, operandOf(type)] as const;
        const equalities = [() => ({ eq: pair }), () => ({ ne: pair })];
        const orders = [
            () => ({ lt: pair }),
            () => ({ le: pair }),
            () => ({ gt: pair }),
            () => ({ ge: pair }),
        ];
        const isOrdered = type === 'integer' || type === 'timestamp';
        return random.pick<() => Condition>(isOrdered ? [...equalities, ...orders] : equalities)();
    }
}
