/* eslint-disable import-x/no-extraneous-dependencies -- only loaded by the build-time populate-files target and tests, never by consumers */
import type { NestableSchema } from 'juniper';
import {
    arraySchema,
    booleanSchema,
    defineRecursive,
    enumSchema,
    mergeSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { nonBlankPattern, wellFormedPattern } from '#internal/lib/text.js';

// The patterns are written out rather than with `\w`, so they read the same in every regular expression dialect
const identifierPattern = '^[A-Za-z][A-Za-z0-9_]*$';
const identifier = stringSchema({ pattern: identifierPattern });

const names = arraySchema(identifier).uniqueItems(true);
const someNames = names.minItems(1);

const valueType = enumSchema({
    enum: [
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
    ] as const,
});

const namedValueTypes = objectSchema()
    .patternProperties(identifierPattern, valueType)
    .additionalProperties(false);

const recordType = objectSchema({
    properties: { fields: namedValueTypes, nullable: booleanSchema() },
    required: ['fields', 'nullable'],
    additionalProperties: false,
});

const factType = mergeSchema().anyOf([valueType, recordType]);

const safeInteger = numberSchema({
    type: 'integer',
    minimum: -Number.MAX_SAFE_INTEGER,
    maximum: Number.MAX_SAFE_INTEGER,
});

// Well-formed Unicode: a JSON Schema pattern is matched by code point, so a lone surrogate is one it excludes
const wellFormedString = stringSchema({ pattern: wellFormedPattern });

const literalValue = mergeSchema().anyOf([
    wellFormedString,
    safeInteger,
    booleanSchema(),
    arraySchema(wellFormedString),
    arraySchema(safeInteger),
]);

const contextName = enumSchema({ enum: ['now', 'subject'] as const });

const operand = mergeSchema()
    .anyOf([
        objectSchema({
            properties: { column: identifier },
            required: ['column'],
            additionalProperties: false,
        }),
        objectSchema({
            properties: { after: identifier },
            required: ['after'],
            additionalProperties: false,
        }),
        objectSchema({
            properties: { fact: identifier, field: identifier },
            required: ['fact'],
            additionalProperties: false,
        }),
        objectSchema({
            properties: { context: contextName },
            required: ['context'],
            additionalProperties: false,
        }),
        objectSchema({
            properties: { literal: literalValue },
            required: ['literal'],
            additionalProperties: false,
        }),
    ])
    .define('Operand');

const pair = tupleSchema().prefixItem(operand).prefixItem(operand);

const visibleTarget = objectSchema({
    properties: {
        view: stringSchema({ pattern: '^[A-Za-z][A-Za-z0-9_]*\\.[A-Za-z][A-Za-z0-9_]*$' }),
        via: someNames,
    },
    required: ['view', 'via'],
    additionalProperties: false,
});

/**
 * An object of exactly one key: how every condition is written.
 *
 * @param key - the condition's operator
 * @param value - schema of its argument
 * @returns schema of the condition
 */
const only = (key: string, value: NestableSchema<unknown>): NestableSchema<unknown> =>
    objectSchema({ required: [key] as never, additionalProperties: false }).properties({
        [key]: value,
    } as never);

const comparisons = ['eq', 'ne', 'lt', 'le', 'gt', 'ge', 'in', 'intersects'] as const;

const condition = defineRecursive<unknown>('Condition', self => {
    const parts = arraySchema(self).minItems(1);
    return mergeSchema().anyOf([
        only('and', parts),
        only('or', parts),
        only('not', self),
        only('const', booleanSchema()),
        ...comparisons.map(op => only(op, pair)),
        only('isNull', operand),
        only('visible', visibleTarget),
        only('code', identifier),
    ]);
});

const rule = objectSchema({
    properties: {
        name: identifier,
        reason: stringSchema({ pattern: [nonBlankPattern, wellFormedPattern] }),
        condition,
    },
    required: ['name', 'condition'],
    additionalProperties: false,
}).define('Rule');

const rules = arraySchema(rule);

const rowFact = objectSchema({
    properties: {
        name: identifier,
        key: someNames,
        type: factType,
        relation: enumSchema({ enum: ['key', 'keyAndSubject'] as const }),
    },
    required: ['name', 'key', 'type'],
    additionalProperties: false,
});

const codeRule = objectSchema({
    properties: { name: identifier, columns: names, facts: names },
    required: ['name', 'columns', 'facts'],
    additionalProperties: false,
});

const view = objectSchema({
    properties: { columns: someNames, allow: rules, deny: rules, boundary: rules },
    required: ['columns', 'allow', 'deny', 'boundary'],
    additionalProperties: false,
});

const ruleSet = objectSchema({
    properties: { allow: rules, deny: rules },
    required: ['allow', 'deny'],
    additionalProperties: false,
}).define('RuleSet');

const after = mergeSchema()
    .anyOf([
        objectSchema({
            properties: { keepsVisible: identifier },
            required: ['keepsVisible'],
            additionalProperties: false,
        }),
        objectSchema({
            properties: {
                mayLoseVisibility: stringSchema({ pattern: [nonBlankPattern, wellFormedPattern] }),
            },
            required: ['mayLoseVisibility'],
            additionalProperties: false,
        }),
    ])
    .define('After');

const scalarLiteral = mergeSchema().anyOf([wellFormedString, safeInteger, booleanSchema()]);

const transition = objectSchema({
    properties: { from: scalarLiteral, to: scalarLiteral, rules: ruleSet },
    required: ['from', 'to', 'rules'],
    additionalProperties: false,
});

const group = mergeSchema().anyOf([
    objectSchema({
        properties: { columns: someNames, rules: ruleSet },
        required: ['columns', 'rules'],
        additionalProperties: false,
    }),
    objectSchema({
        properties: {
            columns: someNames,
            transitions: arraySchema(transition).minItems(1),
        },
        required: ['columns', 'transitions'],
        additionalProperties: false,
    }),
    objectSchema({
        properties: { columns: someNames, leave: ruleSet, enter: ruleSet },
        required: ['columns', 'leave', 'enter'],
        additionalProperties: false,
    }),
]);

const named = (value: NestableSchema<unknown>): NestableSchema<unknown> =>
    objectSchema().patternProperties(identifierPattern, value).additionalProperties(false);

const writes = objectSchema({
    properties: {
        target: identifier,
        references: named(ruleSet),
        groups: named(group),
        create: objectSchema({
            properties: { rules: ruleSet, after },
            required: ['rules', 'after'],
            additionalProperties: false,
        }),
        update: ruleSet,
        delete: ruleSet,
        ops: named(
            objectSchema({
                properties: { groups: someNames, after },
                required: ['groups', 'after'],
                additionalProperties: false,
            })
        ),
        upsert: objectSchema({
            properties: { scopedBy: identifier },
            required: ['scopedBy'],
            additionalProperties: false,
        }),
    },
    required: ['target', 'references', 'groups', 'create', 'update', 'delete', 'ops'],
    additionalProperties: false,
});

const resource = objectSchema({
    properties: {
        key: someNames,
        columns: namedValueTypes,
        immutable: names,
        facts: arraySchema(rowFact),
        code: arraySchema(codeRule),
        views: objectSchema()
            .patternProperties(identifierPattern, view)
            .additionalProperties(false),
        writes,
    },
    required: ['key', 'columns', 'immutable', 'facts', 'code', 'views'],
    additionalProperties: false,
}).define('Resource');

const viewerFact = objectSchema({
    properties: { name: identifier, type: factType },
    required: ['name', 'type'],
    additionalProperties: false,
});

/**
 * The JSON Schema of a policy document (SPEC.md, "Policy documents"), published as `lamassu/policy.schema.json`.
 * Only the shape: names, types and references are checked when the policy is defined.
 */
export const policySchema = objectSchema({
    title: 'lamassu policy document',
    description:
        'A lamassu policy as plain data. See https://github.com/JacobLey/leyman/blob/main/tools/lamassu/ts/SPEC.md',
    properties: {
        lamassu: enumSchema({ enum: ['0.2'] as const }),
        subject: enumSchema({ enum: ['integer', 'string'] as const }),
        facts: arraySchema(viewerFact),
        resources: objectSchema()
            .patternProperties(identifierPattern, resource)
            .additionalProperties(false),
    },
    required: ['lamassu', 'subject', 'facts', 'resources'],
    additionalProperties: false,
});
