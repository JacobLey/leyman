import type { StrictModeViolation } from './errors.js';
import type { Dialect, JsonType, TypeFamily } from './keywords.js';
import type { SchemaObject } from './read-keyword.js';
import type { DocumentIndex, OpenApiFile, Target } from './resources.js';
import type { TsDoc, TsIndex, TsProperty, TsType } from './ts-type.js';
import {
    GeneverError,
    GeneverInvalidSchemaError,
    GeneverStrictModeError,
    GeneverUnsupportedError,
} from './errors.js';
import { inlineClosingReferences } from './inline-references.js';
import {
    besideRefKeywords,
    genericKeywords,
    newerKeywords,
    openApi30Keywords,
    openApiKeywords,
    typeKeywords,
    unsupportedKeywords,
} from './keywords.js';
import { TypeNames } from './names.js';
import { operationHelpers } from './operation-helpers.js';
import { operationTypes } from './operations.js';
import { canMatchEveryKey, patternType } from './pattern.js';
import { childPointer, decodeSegment } from './pointer.js';
import {
    isFalseSchema,
    isJsonType,
    isSchemaObject,
    jsonLiteral,
    readBound,
    readCount,
    readDoc,
    readObject,
    readPattern,
    readPropertyNames,
    readSchemaArray,
    readTypes,
} from './read-keyword.js';
import { draftOf, indexDocument, inputSchemas, resolveReference } from './resources.js';
import {
    booleanType,
    canMatchPattern,
    closeEvaluated,
    exclude,
    intersection,
    isNever,
    neverType,
    nullType,
    numberType,
    objectType,
    onlyKeys,
    rejectedRequired,
    stringType,
    union,
    unknownType,
} from './ts-type.js';
import { compareCodeUnits, visitEntries, visitOrder } from './visit-order.js';

/**
 * Default for `typedMinItems`, the same as Juniper's.
 */
export const defaultTypedMinItems = 3;

/**
 * Read the `typedMinItems` option. Anything but a count is rejected rather than ignored: `NaN` or `-1`
 * would otherwise turn typed `minItems` off without saying so.
 *
 * @param typedMinItems - the option, if given
 * @returns the option, or {@link defaultTypedMinItems} if not given
 * @throws {TypeError} if it is not a non-negative integer
 */
export const readTypedMinItems = (typedMinItems: number | undefined): number => {
    if (typedMinItems === undefined) {
        return defaultTypedMinItems;
    }
    if (!Number.isSafeInteger(typedMinItems) || typedMinItems < 0) {
        throw new TypeError(
            `typedMinItems must be a non-negative integer, got ${String(typedMinItems)}`
        );
    }
    return typedMinItems;
};

export interface ConvertOptions {
    /**
     * Unknown keywords strict mode allows.
     */
    readonly allowKeywords: ReadonlySet<string>;
    /**
     * JSON Pointers of the aliases the loader embedded (`{ $id, $ref }` giving another URI to a loaded
     * resource). They are not types of their own, and references see through them.
     */
    readonly aliases: ReadonlySet<string>;
    /**
     * URI the document was read from, which relative `$id`s and `$ref`s resolve against.
     */
    readonly baseUri: string;
    /**
     * Flavor of JSON Schema, which decides the keywords allowed (e.g. `nullable` in OpenAPI 3.0).
     */
    readonly dialect: Dialect;
    /**
     * OpenAPI files the document references, keyed by URI. Their schemas have their own dialect.
     */
    readonly files: ReadonlyMap<string, OpenApiFile>;
    /**
     * Give an object schema that allows other keys, by leaving out `additionalProperties`, an index signature for
     * them, `[key: string]: unknown`.
     */
    readonly openObjects: boolean;
    /**
     * Also generate `OperationRequest`, with parameters' defaults filled in, for an OpenAPI document.
     */
    readonly parameterDefaults: boolean;
    /**
     * Fail on schemas that are valid, but likely mistakes. See the README for the rules.
     */
    readonly strict: boolean;
    /**
     * Largest `minItems` typed as that many required items, e.g. `[T, ...T[]]` for `minItems: 1`.
     */
    readonly typedMinItems: number;
}

/**
 * A type to generate, with its name.
 */
export interface NamedType {
    readonly doc: TsDoc | null;
    readonly name: string;
    /**
     * JSON Pointer to what the type is generated from: its schema, or a document's `paths`. None for a helper.
     */
    readonly pointer?: string;
    /**
     * Type parameters, e.g. `<Id extends keyof Operations>`, for the generic helpers of a document's operations.
     */
    readonly parameters?: string;
    /**
     * `false` for a helper the exported types use, but nothing else needs.
     */
    readonly exported?: boolean;
    /**
     * The type, or its TypeScript source for a helper that is the same in every document.
     */
    readonly type: string | TsType;
}

/**
 * Context a subschema inherits from the schema it is applied with, e.g. the members of `allOf`.
 */
interface Scope {
    /**
     * Types of the properties declared by this schema and its parents, for keywords that name a property
     * without declaring it, e.g. `required` in a `then`.
     */
    readonly properties: ReadonlyMap<string, TsType>;
    /**
     * Types of the parent schema. Type specific keywords without a `type` of their own apply to these.
     */
    readonly types: readonly JsonType[] | null;
    /**
     * Canonical JSON Pointers of the referenced schemas this one is part of, without a property or item
     * in between, so it applies to the same value: the named type being converted, and any schema inlined
     * into it. A `$ref` back to one of them never matches anything a terminating validator could accept.
     */
    readonly unguarded: readonly string[];
    /**
     * This schema and its parents, which apply to the same value.
     */
    readonly schemas: readonly LocatedSchema[];
}

/**
 * A schema, and the JSON Pointer to it.
 */
interface LocatedSchema {
    readonly pointer: string;
    readonly schema: unknown;
}

const emptyScope: Scope = { properties: new Map(), types: null, unguarded: [], schemas: [] };

/**
 * Keywords whose subschemas apply to the same value as their schema, rather than to a property or item:
 * one schema, or a collection (array or map) of them.
 */
const sameValueKeywords = ['if', 'then', 'else', 'not'] as const;
const sameValueCollectionKeywords = [
    'allOf',
    'anyOf',
    'oneOf',
    'dependentSchemas',
    'dependencies',
] as const;

/**
 * Name of the type of a referenced schema: a definition (in any `$defs`, `definitions`, or OpenAPI's
 * `components.schemas`) is named after its key, and anything else after its whole path in its file.
 *
 * @param pointer - canonical JSON Pointer to the schema, which may be in an OpenAPI file
 * @returns name, before it is made a valid and unique type name
 */
const referenceName = (pointer: string): string => {
    const parent = pointer.slice(0, pointer.lastIndexOf('/'));
    const isDefinition =
        parent.endsWith('/$defs') ||
        parent.endsWith('/definitions') ||
        // In the input, or in another OpenAPI document
        parent.endsWith('#/components/schemas');
    const segments = pointer
        .slice(isDefinition ? parent.length + 1 : pointer.indexOf('#') + 2)
        .split('/')
        .map(segment => decodeSegment(segment));
    return segments.join(' ');
};

/**
 * Types without keywords that narrow them.
 */
const primitiveTypes: Readonly<Partial<Record<JsonType, TsType>>> = {
    boolean: booleanType,
    integer: numberType,
    null: nullType,
    number: numberType,
};

/**
 * Every JSON type. `integer` is left out, as `number` includes it.
 */
const everyType: readonly JsonType[] = ['array', 'boolean', 'null', 'number', 'object', 'string'];

/**
 * JSON type of a value, as used by `enum` and `const`.
 *
 * @param value - an allowed value
 * @returns the most specific type of the value
 */
const typeOfValue = (value: unknown): JsonType => {
    if (value === null) {
        return 'null';
    }
    if (Array.isArray(value)) {
        return 'array';
    }
    if (typeof value === 'number') {
        // eslint-disable-next-line unicorn/prefer-number-is-safe-integer -- JSON Schema integers include those too large to be safe, e.g. `1e20`
        return Number.isInteger(value) ? 'integer' : 'number';
    }
    return typeof value as 'boolean' | 'object' | 'string';
};

/**
 * Lowest (or highest) value of a number range, and whether it is excluded.
 */
interface Bound {
    exclusive: boolean;
    value: number;
}

/**
 * The tighter of two bounds of a number range.
 *
 * @param a - a bound, or `null` if absent
 * @param b - another bound, or `null` if absent
 * @param direction - `1` for a lower bound (the larger value is tighter), `-1` for an upper bound
 * @returns the tighter bound, or `null` if both are absent
 */
const tighterBound = (a: Bound | null, b: Bound | null, direction: -1 | 1): Bound | null => {
    if (!a || !b) {
        return a ?? b;
    }
    if (a.value === b.value) {
        return { exclusive: a.exclusive || b.exclusive, value: a.value };
    }
    return (a.value - b.value) * direction > 0 ? a : b;
};

/**
 * Value of a number bound keyword, or `null` if absent.
 */
type KeywordBound = boolean | number | null;

/**
 * Bound of a number range, from its inclusive and exclusive keywords.
 *
 * @param inclusive - `minimum` or `maximum`
 * @param exclusive - `exclusiveMinimum` or `exclusiveMaximum`, which is a boolean in OpenAPI 3.0 and draft-04
 * @param direction - `1` for a lower bound, `-1` for an upper bound
 * @returns the tighter bound, or `null` if there is none
 */
const numberBound = (
    inclusive: KeywordBound,
    exclusive: KeywordBound,
    direction: -1 | 1
): Bound | null =>
    tighterBound(
        typeof inclusive === 'number' ? { exclusive: exclusive === true, value: inclusive } : null,
        typeof exclusive === 'number' ? { exclusive: true, value: exclusive } : null,
        direction
    );

/**
 * Sort by code unit, so the order is the same in every locale.
 *
 * @param a - type to compare
 * @param b - other type to compare
 * @returns negative if `a` sorts first, positive if `b` does
 */
const compareNames = (a: NamedType, b: NamedType): number =>
    // eslint-disable-next-line sonarjs/strings-comparison -- See above
    a.name < b.name ? -1 : Number(a.name > b.name);

/**
 * Whether a type keyword (e.g. `maxLength`) applies to a JSON type. Number keywords apply to integers too.
 *
 * @param family - type the keyword applies to
 * @param type - JSON type
 * @returns true if the keyword constrains values of the type
 */
const isApplicable = (family: JsonType, type: JsonType): boolean =>
    type === family || (type === 'integer' && family === 'number');

const isStringKeyword = (type: TsType): boolean =>
    type.kind === 'keyword' && type.keyword === 'string';

const isExcludable = (type: TsType): boolean =>
    type.kind === 'literal' || (type.kind === 'keyword' && type.keyword === 'null');

/**
 * The keywords whose effect a type only approximates: compositions (`oneOf` is converted as `anyOf`) and references.
 */
const approximateKeywords: ReadonlySet<string> = new Set([
    '$dynamicRef',
    '$recursiveRef',
    '$ref',
    'allOf',
    'anyOf',
    'else',
    'if',
    'not',
    'oneOf',
    'then',
]);

/**
 * Whether the keywords of a type (e.g. `pattern` of strings) can reject some values of a member of a type: of any
 * member but `null` and the literals of other types.
 *
 * @param family - type the keywords apply to
 * @param member - member of a type
 * @returns true if they can
 */
const isConstrained = (family: string, member: TsType): boolean =>
    member.kind === 'literal'
        ? typeof member.value === family
        : member.kind !== 'keyword' || member.keyword !== 'null';

/**
 * Whether the type of a schema, a union of members, is exactly the values it accepts. Its `type`, `const`, `enum` and
 * `nullable` are converted exactly and annotations accept every value, but compositions and references, and the
 * keywords of a type that a member has (`pattern` of a string), are only approximated.
 *
 * @param schema - schema, or a boolean schema, whose type is always exact
 * @param members - members of its type
 * @returns true if no keyword of it is approximated
 */
const isExact = (schema: unknown, members: readonly TsType[]): boolean =>
    !isSchemaObject(schema) ||
    Object.keys(schema).every(keyword => {
        if (approximateKeywords.has(keyword)) {
            return false;
        }
        const families = typeKeywords.get(keyword) ?? [];
        return families.every(family => members.every(member => !isConstrained(family, member)));
    });

/**
 * `enum` and `const`.
 *
 * @param schema - schema with the keywords
 * @param pointer - JSON Pointer to the schema
 * @returns types of the allowed values
 * @throws {GeneverInvalidSchemaError} if `enum` is not an array
 */
const valueTypes = (schema: SchemaObject, pointer: string): TsType[] => {
    const values: TsType[] = [];
    if (schema.enum !== undefined) {
        if (!Array.isArray(schema.enum)) {
            throw new GeneverInvalidSchemaError('enum must be an array', {
                pointer: childPointer(pointer, 'enum'),
            });
        }
        values.push(union(schema.enum.map(value => jsonLiteral(value))));
    }
    if (Object.hasOwn(schema, 'const')) {
        values.push(jsonLiteral(schema.const));
    }
    return values;
};

/**
 * Why an object schema accepts no objects, if it doesn't.
 *
 * @param schema - schema of the objects
 * @param pointer - JSON Pointer to the schema
 * @param required - required property names
 * @param scope - context of the schema, including its own properties
 * @returns description of the contradiction, or `null` if there is none
 */
const objectContradiction = (
    schema: SchemaObject,
    pointer: string,
    required: readonly string[],
    scope: Scope
): string | null => {
    const minProperties =
        readCount(schema.minProperties, childPointer(pointer, 'minProperties')) ?? 0;
    const maxProperties = readCount(schema.maxProperties, childPointer(pointer, 'maxProperties'));
    const unique = new Set(required);
    if (maxProperties !== null && Math.max(minProperties, unique.size) > maxProperties) {
        return '"minProperties" or "required" need more properties than "maxProperties" allows';
    }
    const never = required.find(name => {
        const type = scope.properties.get(name);
        return type?.kind === 'keyword' && type.keyword === 'never';
    });
    return never === undefined ? null : `Required property "${never}" is never valid`;
};

/**
 * Whether a closed object schema allows only the keys of its own `properties` and `patternProperties`: when
 * `additionalProperties` closes it, or `unevaluatedProperties` does without `allOf` members or a `$ref`, whose keys it
 * allows too.
 *
 * @param schema - schema of the closed objects
 * @returns true if only its own keys are allowed
 */
const isOwnKeys = (schema: SchemaObject): boolean =>
    schema.additionalProperties !== undefined ||
    (schema.allOf === undefined && schema.$ref === undefined);

/**
 * Why a closed object schema accepts no objects, if it doesn't: it allows only its own keys (see {@link isOwnKeys}),
 * and `minProperties` needs more than its properties.
 *
 * @param schema - schema of the closed objects
 * @param pointer - JSON Pointer to the schema
 * @returns description of the contradiction, or `null` if there is none
 */
const closedContradiction = (schema: SchemaObject, pointer: string): string | null => {
    const minProperties =
        readCount(schema.minProperties, childPointer(pointer, 'minProperties')) ?? 0;
    return isOwnKeys(schema) &&
        schema.patternProperties === undefined &&
        minProperties > Object.keys(schema.properties ?? {}).length
        ? '"minProperties" is more than the properties allowed'
        : null;
};

/**
 * Check an OpenAPI `discriminator` names a property. It doesn't change the type.
 *
 * @param discriminator - value of the keyword
 * @param pointer - JSON Pointer to the keyword
 * @throws {GeneverInvalidSchemaError} if it has no `propertyName`
 */
const checkDiscriminator = (discriminator: unknown, pointer: string): void => {
    if (typeof readObject(discriminator, pointer).propertyName !== 'string') {
        throw new GeneverInvalidSchemaError('discriminator must have a propertyName', {
            pointer: childPointer(pointer, 'propertyName'),
        });
    }
};

/**
 * Keywords of a schema that only groups definitions, such as a bundled file of shared `$defs`.
 */
const groupKeywords = new Set([
    '$comment',
    '$defs',
    '$id',
    '$schema',
    'definitions',
    'description',
    'title',
]);

/**
 * Whether a key of `patternProperties` matches a property name.
 *
 * @param pattern - regular expression
 * @param name - property name
 * @returns true if it does, or false for an invalid expression, which converting `patternProperties` reports
 */
const canMatch = (pattern: string, name: string): boolean => {
    try {
        const expression = new RegExp(pattern, 'u');
        return expression.test(name);
    } catch {
        return false;
    }
};

/**
 * The schemas a keyword lists, in an array or by key.
 *
 * @param schema - schema object
 * @param pointer - JSON Pointer to the schema
 * @param keyword - keyword of a collection of schemas
 * @returns each schema, or none if the keyword is absent, or invalid, which converting it reports
 */
const subschemas = (schema: SchemaObject, pointer: string, keyword: string): LocatedSchema[] =>
    typeof schema[keyword] === 'object' && schema[keyword] !== null
        ? Object.entries(schema[keyword]).map(([key, subschema]) => ({
              pointer: childPointer(childPointer(pointer, keyword), key),
              schema: subschema as unknown,
          }))
        : [];

/**
 * Whether a schema only groups other definitions, and so is not a type of its own.
 * Its definitions are still types when referenced, and it is too if referenced itself.
 *
 * @param schema - a definition
 * @returns true if the schema has definitions, and no keywords other than annotations
 */
const isDefinitionGroup = (schema: unknown): boolean =>
    isSchemaObject(schema) &&
    (schema.$defs !== undefined || schema.definitions !== undefined) &&
    Object.keys(schema).every(keyword => groupKeywords.has(keyword));

/**
 * Converts a JSON Schema document to types.
 *
 * The root schema, every definition (`$defs`/`definitions`) at the root of the document,
 * and any other schema targeted by a `$ref`, becomes a named type.
 * Everything else is inlined.
 */
export class Converter {
    readonly #options: ConvertOptions;
    readonly #root: unknown;
    readonly #names = new TypeNames();
    /**
     * Name of each schema that is generated as a named type, keyed by JSON Pointer.
     */
    readonly #named = new Map<string, string>();
    /**
     * Named schemas, in the order they were found. Converting one may find more.
     */
    readonly #pending: { name: string; pointer: string; schema: unknown }[] = [];
    /**
     * Schema resources and anchors of the document, which references resolve to.
     */
    #index: DocumentIndex | null = null;
    /**
     * Result of {@link #sameValueReferences}, keyed by the referenced schema's pointer.
     */
    readonly #sameValueCache = new Map<string, ReadonlySet<string>>();
    /**
     * Types of the schemas {@link #reference} inlined, keyed by their pointer and those of the schemas they are part of.
     */
    readonly #inlined = new Map<string, TsType>();
    /**
     * Strict mode rules the document breaks, in the order found, keyed by their pointer and message.
     */
    readonly #violations = new Map<string, StrictModeViolation>();

    /**
     * @param root - root schema document
     * @param options - conversion options
     */
    public constructor(root: unknown, options: ConvertOptions) {
        this.#root = root;
        this.#options = options;
    }

    /**
     * Convert the document.
     *
     * @param rootName - name of the root schema's type
     * @returns named types, starting with the root, then the rest sorted by name
     * @throws {GeneverError} if the schema is invalid, breaks a strict mode rule, or is not supported
     */
    public convert(rootName: string): NamedType[] {
        return this.#checked(() => this.#convertSchema(rootName));
    }

    /**
     * Convert an OpenAPI document. Each of its `components.schemas` becomes a named type, followed by
     * `Paths` and `Operations` for its operations, if it has any.
     *
     * @returns named types: components sorted by name, then the operation types
     * @throws {GeneverError} if a schema is invalid, breaks a strict mode rule, or is not supported
     */
    public convertDocument(): NamedType[] {
        return this.#checked(() => this.#convertOperations());
    }

    #convertSchema(rootName: string): NamedType[] {
        this.#index = indexDocument(this.#root, inputSchemas(this.#root, false), {
            baseUri: this.#options.baseUri,
            files: this.#options.files,
        });
        this.#register('#', rootName, this.#root);
        this.#registerDefinitions();

        const types = this.#convertPending();
        const inline = inlineClosingReferences(types);
        const [root, ...rest] = types.map(named => ({ ...named, type: inline(named.type) }));
        return [root!, ...rest.toSorted(compareNames)];
    }

    #convertOperations(): NamedType[] {
        this.#registerContainer(['components', 'schemas']);
        // A document is not a schema, but each of its components is
        this.#index = indexDocument(this.#root, inputSchemas(this.#root, true), {
            baseUri: this.#options.baseUri,
            files: this.#options.files,
        });
        // Reserved after the components, so they keep their names
        const pathsName = this.#names.reserve('Paths');
        const operationsName = this.#names.reserve('Operations');
        const helperNames = {
            operations: operationsName,
            field: this.#names.reserve('OperationField'),
            json: this.#names.reserve('OperationJson'),
            input: this.#names.reserve('OperationInput'),
            result: this.#names.reserve('OperationResult'),
            ...(this.#options.parameterDefaults && {
                request: this.#names.reserve('OperationRequest'),
                requestParameters: this.#names.reserve('OperationRequestParameters'),
            }),
        };
        const operations = operationTypes(
            this.#root,
            {
                convert: (schema, pointer) => this.#convert(schema, pointer, emptyScope),
                resolve: (ref, refPointer) => this.#resolve(ref, refPointer),
            },
            operationsName
        );
        const types = this.#convertPending();
        const inline = inlineClosingReferences(types);
        return [
            ...types.map(named => ({ ...named, type: inline(named.type) })).toSorted(compareNames),
            ...(operations
                ? [
                      {
                          doc: null,
                          name: pathsName,
                          pointer: '#/paths',
                          type: inline(operations.paths),
                      },
                      { doc: null, name: operationsName, type: inline(operations.operations) },
                      ...operationHelpers(helperNames, operations.requestParameters),
                  ]
                : []),
        ];
    }

    #convertPending(): (NamedType & { readonly type: TsType })[] {
        const types: (NamedType & { readonly type: TsType })[] = [];
        // `#pending` grows while converting, as references are found. An array iterator includes them.
        for (const { name, pointer, schema } of this.#pending) {
            types.push({
                name,
                pointer,
                doc: readDoc(schema),
                type: this.#convert(schema, pointer, { ...emptyScope, unguarded: [pointer] }),
            });
        }
        return types;
    }

    /**
     * Name every definition at the root of the document, so each is generated even if it is not referenced.
     */
    #registerDefinitions(): void {
        this.#registerContainer(['$defs']);
        this.#registerContainer(['definitions']);
    }

    /**
     * Name every schema of a container, such as `$defs`.
     *
     * @param path - keys of the container, from the root of the document
     * @throws {GeneverInvalidSchemaError} if the container, or an object on the way to it, is not an object
     */
    #registerContainer(path: readonly string[]): void {
        if (!isSchemaObject(this.#root)) {
            return;
        }
        let container = this.#root;
        let containerPointer = '#';
        for (const key of path) {
            if (container[key] === undefined) {
                return;
            }
            containerPointer = childPointer(containerPointer, key);
            container = readObject(container[key], containerPointer);
        }
        for (const name of visitOrder(container)) {
            const schema = container[name];
            const pointer = childPointer(containerPointer, name);
            if (!isDefinitionGroup(schema) && !this.#options.aliases.has(pointer)) {
                this.#register(pointer, name, schema);
            }
        }
    }

    #register(pointer: string, name: string, schema: unknown): string {
        const existing = this.#named.get(pointer);
        if (existing !== undefined) {
            return existing;
        }
        const reserved = this.#names.reserve(name);
        this.#named.set(pointer, reserved);
        this.#pending.push({ name: reserved, pointer, schema });
        return reserved;
    }

    /**
     * Resolve a `$ref`, seeing through the aliases the loader embedded.
     *
     * @param ref - value of the `$ref` keyword
     * @param refPointer - JSON Pointer to the `$ref` keyword
     * @returns the schema it refers to
     * @throws {GeneverInvalidSchemaError} if the `$ref` is invalid
     * @throws {GeneverUnsupportedError} if the `$ref` is to another document
     */
    #resolve(ref: unknown, refPointer: string): Target {
        if (typeof ref !== 'string') {
            throw new GeneverInvalidSchemaError('$ref must be a string', { pointer: refPointer });
        }
        const schemaPointer = refPointer.slice(0, refPointer.lastIndexOf('/'));
        let target = resolveReference(this.#index!, ref, schemaPointer);
        // The loader only aliases a URI it already knows, so following aliases ends at a schema that is not one
        while (this.#options.aliases.has(target.pointer)) {
            // The loader writes each alias as `{ $id, $ref }`, with an absolute URI
            target = resolveReference(
                this.#index!,
                (target.schema as { $ref: string }).$ref,
                target.pointer
            );
        }
        return target;
    }

    /**
     * Every schema a schema refers to, directly or through others, that applies to the same value:
     * by `$ref`s outside any property or item.
     *
     * @param target - referenced schema
     * @returns canonical JSON Pointers of the schemas
     */
    #sameValueReferences(target: Target): ReadonlySet<string> {
        const cached = this.#sameValueCache.get(target.pointer);
        if (cached) {
            return cached;
        }
        const found = new Set<string>();
        const visit = (schema: unknown, pointer: string): void => {
            if (!isSchemaObject(schema)) {
                return;
            }
            for (const keyword of sameValueKeywords) {
                visit(schema[keyword], childPointer(pointer, keyword));
            }
            for (const keyword of sameValueCollectionKeywords) {
                const value = schema[keyword];
                // `dependencies` values may also be arrays of property names, which are skipped
                if (Array.isArray(value) || isSchemaObject(value)) {
                    for (const [key, subschema] of Object.entries(value)) {
                        visit(subschema, childPointer(childPointer(pointer, keyword), key));
                    }
                }
            }
            if (schema.$ref === undefined) {
                return;
            }
            let referenced: Target;
            try {
                referenced = this.#resolve(schema.$ref, childPointer(pointer, '$ref'));
            } catch {
                // Thrown when the reference itself is converted
                return;
            }
            if (found.has(referenced.pointer)) {
                return;
            }
            found.add(referenced.pointer);
            visit(referenced.schema, referenced.pointer);
        };
        visit(target.schema, target.pointer);
        this.#sameValueCache.set(target.pointer, found);
        return found;
    }

    /**
     * Whether a schema's objects are closed by `unevaluatedProperties: false` (or `{ "not": {} }`, the same) without
     * `additionalProperties`, as {@link #closesUnevaluated} says. Its schema is otherwise never read, so only
     * `isFalseSchema` decides.
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @returns true if `unevaluatedProperties` closes its objects
     */
    #isClosedUnevaluated(schema: SchemaObject, pointer: string): boolean {
        return (
            schema.additionalProperties === undefined &&
            isFalseSchema(schema.unevaluatedProperties) &&
            this.#closesUnevaluated(schema, pointer)
        );
    }

    /**
     * Whether `unevaluatedProperties: false` closes a schema's objects as `additionalProperties: false` does, because the
     * keys it evaluates are known statically: those of the `properties` of the schema, its `allOf` members and the
     * schemas its `$ref`s refer to, at any depth, and of the schema's own `patternProperties`. A keyword that evaluates
     * keys only for some values (`anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`) leaves it
     * open, as does an `additionalProperties` or `unevaluatedProperties` among them other than `false` (see
     * `isFalseSchema`), which evaluates every key, and the `patternProperties` of a member: the closed object would drop
     * the member's index signature for those keys, as it has none of its own.
     *
     * @param schema - schema with `unevaluatedProperties: false` (or `{ "not": {} }`) and no `additionalProperties`
     * @param pointer - JSON Pointer to the schema
     * @returns true if it closes the schema's objects
     */
    #closesUnevaluated(schema: SchemaObject, pointer: string): boolean {
        const visited = new Set<string>();
        const isStatic = (node: unknown, nodePointer: string, isRoot: boolean): boolean => {
            if (!isSchemaObject(node) || visited.has(nodePointer)) {
                return true;
            }
            visited.add(nodePointer);
            const hasConditional =
                ['anyOf', 'oneOf', 'if', 'dependentSchemas'].some(
                    keyword => node[keyword] !== undefined
                ) ||
                (isSchemaObject(node.dependencies) &&
                    Object.values(node.dependencies).some(value => !Array.isArray(value)));
            // An `additionalProperties` or `unevaluatedProperties` no value is valid for evaluates no key of a valid
            // value, as that key would make it invalid
            const isEvaluatingOthers =
                !isRoot &&
                ((node.additionalProperties !== undefined &&
                    !isFalseSchema(node.additionalProperties)) ||
                    (node.unevaluatedProperties !== undefined &&
                        !isFalseSchema(node.unevaluatedProperties)) ||
                    node.patternProperties !== undefined);
            if (hasConditional || isEvaluatingOthers) {
                return false;
            }
            const members = Array.isArray(node.allOf) ? (node.allOf as unknown[]) : [];
            if (
                members.some(
                    (member, i) =>
                        !isStatic(
                            member,
                            childPointer(childPointer(nodePointer, 'allOf'), i),
                            false
                        )
                )
            ) {
                return false;
            }
            if (node.$ref === undefined) {
                return true;
            }
            try {
                const target = this.#resolve(node.$ref, childPointer(nodePointer, '$ref'));
                return isStatic(target.schema, target.pointer, false);
            } catch {
                // Thrown when the reference itself is converted
                return false;
            }
        };
        return isStatic(schema, pointer, true);
    }

    /**
     * The type of a `$ref`: usually the referenced schema's named type.
     *
     * A reference back to a schema it is part of, applying to the same value, is `never`: it can never be
     * why a value is valid, and a validator would recurse forever on it. A schema that would only reach
     * back to this one (e.g. a mutual `anyOf`) is inlined, as TypeScript rejects a type alias that refers
     * to itself outside an object or array.
     *
     * @param ref - value of the `$ref` keyword
     * @param refPointer - JSON Pointer to the `$ref` keyword
     * @param scope - context of the schema with the `$ref`
     * @returns type of the referenced schema
     */
    #reference(ref: unknown, refPointer: string, scope: Scope): TsType {
        const target = this.#resolve(ref, refPointer);
        if (scope.unguarded.includes(target.pointer)) {
            this.#strictError(
                `$ref "${ref as string}" refers back to a schema it is part of, without a property or item in between, so it never matches`,
                refPointer
            );
            return neverType;
        }
        const reachable = this.#sameValueReferences(target);
        const reached = scope.unguarded.filter(pointer => reachable.has(pointer));
        if (reached.length > 0) {
            // Its type depends only on which of them it reaches, by any path here, of which there may be many
            const key = JSON.stringify([target.pointer, ...reached.toSorted(compareCodeUnits)]);
            let type = this.#inlined.get(key);
            if (type === undefined) {
                type = this.#convert(target.schema, target.pointer, {
                    ...emptyScope,
                    unguarded: [...reached, target.pointer],
                });
                this.#inlined.set(key, type);
            }
            return type;
        }
        return {
            kind: 'reference',
            name: this.#register(target.pointer, referenceName(target.pointer), target.schema),
        };
    }

    /**
     * Check, in strict mode, that a schema's `discriminator` can tell its branches apart: the
     * property is required, by the schema or by every `oneOf`/`anyOf` branch, and every `mapping`
     * target exists. Its value isn't checked, as OpenAPI may infer it from a component's name.
     *
     * @param schema - schema with a `discriminator`
     * @param pointer - JSON Pointer to the schema
     */
    #checkDiscriminatorUse(schema: SchemaObject, pointer: string): void {
        const discriminatorPointer = childPointer(pointer, 'discriminator');
        const { propertyName, mapping } = schema.discriminator as {
            propertyName: string;
            mapping?: unknown;
        };
        const branchesKeyword = ['oneOf', 'anyOf'].find(keyword => Array.isArray(schema[keyword]));
        const branches =
            branchesKeyword === undefined ? [] : (schema[branchesKeyword] as unknown[]);
        const isRequired =
            this.#requires(schema, pointer, propertyName) ||
            (branches.length > 0 &&
                branches.every((branch, i) =>
                    this.#requires(
                        branch,
                        childPointer(childPointer(pointer, branchesKeyword!), i),
                        propertyName
                    )
                ));
        if (!isRequired) {
            this.#strictError(
                `discriminator property "${propertyName}" must be required, by the schema or by every oneOf or anyOf branch`,
                discriminatorPointer
            );
        }

        const mappingPointer = childPointer(discriminatorPointer, 'mapping');
        const targets = mapping === undefined ? {} : readObject(mapping, mappingPointer);
        for (const value of visitOrder(targets)) {
            const targetPointer = childPointer(mappingPointer, value);
            if (this.#mappedSchema(targets[value], targetPointer) === null) {
                this.#strictError(
                    `discriminator mapping "${value}" refers to a schema that does not exist`,
                    targetPointer
                );
            }
        }
    }

    /**
     * The schema a value of a `discriminator`'s `mapping` refers to: by a reference, or by its name in the document's
     * components.
     *
     * @param target - what the value is mapped to
     * @param pointer - JSON Pointer to it
     * @returns the schema, or `null` if it does not exist
     */
    #mappedSchema(target: unknown, pointer: string): Target | null {
        const ref =
            typeof target === 'string' && !target.includes('/')
                ? childPointer('#/components/schemas', target)
                : target;
        try {
            return this.#resolve(ref, childPointer(pointer, '$ref'));
        } catch {
            return null;
        }
    }

    /**
     * What an OpenAPI `discriminator` says of a branch: its property has the values `mapping` maps to the branch's
     * schema, so the union narrows on it. Only where the branch says less itself, as one whose property is any string,
     * and doesn't disagree.
     *
     * JSON Schema has no `mapping`, so a validator reads nothing from it.
     *
     * @param schema - schema with the branches, and any `discriminator`, checked already
     * @param pointer - JSON Pointer to the schema
     * @param branch - member of its `anyOf` or `oneOf`
     * @returns type of an object with the property, or `unknown` if there is nothing to add
     */
    #mappedValues(schema: SchemaObject, pointer: string, branch: LocatedSchema): TsType {
        const discriminator = schema.discriminator as
            | { readonly mapping?: SchemaObject; readonly propertyName: string }
            | undefined;
        if (
            discriminator?.mapping === undefined ||
            this.#dialectOf(pointer) === 'draft-2020-12' ||
            !isSchemaObject(branch.schema) ||
            branch.schema.$ref === undefined
        ) {
            return unknownType;
        }
        const { mapping, propertyName: name } = discriminator;
        const target = this.#resolve(branch.schema.$ref, childPointer(branch.pointer, '$ref'));
        const mappingPointer = childPointer(childPointer(pointer, 'discriminator'), 'mapping');
        const values = Object.keys(mapping).filter(
            value =>
                this.#mappedSchema(mapping[value], childPointer(mappingPointer, value))?.pointer ===
                target.pointer
        );
        if (values.length === 0 || !this.#canNarrow(target, name, values)) {
            return unknownType;
        }
        return {
            kind: 'object',
            index: [],
            properties: [
                {
                    name,
                    doc: null,
                    optional: !this.#requires(target.schema, target.pointer, name),
                    type: union(values.map(value => ({ kind: 'literal', value }))),
                },
            ],
        };
    }

    /**
     * Whether a schema allows a property any of some values, and others: every schema for it, in the schema's
     * `properties` or those of its `$ref` and `allOf`, is any string, or an `enum` with all of them.
     *
     * @param located - schema of an object
     * @param name - property name
     * @param values - values of the property
     * @returns true if the values narrow the property's type
     */
    #canNarrow(located: LocatedSchema, name: string, values: readonly string[]): boolean {
        const seen = new Set<string>();
        const visit = ({ pointer, schema }: LocatedSchema, find: string | null): boolean[] => {
            if (!isSchemaObject(schema) || seen.has(pointer)) {
                return [];
            }
            seen.add(pointer);
            const applied = this.#inDialect(schema, pointer);
            const found = [
                ...this.#referenced(applied, pointer),
                ...subschemas(applied, pointer, 'allOf'),
            ].flatMap(member => visit(member, find));
            if (find !== null) {
                const property = subschemas(applied, pointer, 'properties').filter(
                    ({ pointer: propertyPointer }) =>
                        propertyPointer === childPointer(childPointer(pointer, 'properties'), find)
                );
                return [...found, ...property.flatMap(member => visit(member, null))];
            }
            if (applied.enum === undefined && applied.const === undefined) {
                return applied.type === undefined
                    ? found
                    : [...found, applied.type === 'string' && applied.pattern === undefined];
            }
            const allowed = Array.isArray(applied.enum) ? (applied.enum as unknown[]) : [];
            return [
                ...found,
                allowed.length > values.length && values.every(value => allowed.includes(value)),
            ];
        };
        const allowing = visit(located, name);
        return allowing.length > 0 && allowing.every(Boolean);
    }

    /**
     * Whether a schema requires a property, itself or through a `$ref` or `allOf`.
     *
     * @param schema - schema to check
     * @param pointer - JSON Pointer to the schema
     * @param property - property name
     * @param [seen] - schemas already checked, to stop at cycles
     * @returns true if every valid value has the property
     */
    #requires(
        schema: unknown,
        pointer: string,
        property: string,
        seen: ReadonlySet<string> = new Set()
    ): boolean {
        if (!isSchemaObject(schema) || seen.has(pointer)) {
            return false;
        }
        if (Array.isArray(schema.required) && schema.required.includes(property)) {
            return true;
        }
        const next = new Set([...seen, pointer]);
        if (schema.$ref !== undefined) {
            const refPointer = childPointer(pointer, '$ref');
            let target: Target;
            try {
                target = this.#resolve(schema.$ref, refPointer);
            } catch {
                // Converting the reference reports it, rather than a misleading discriminator error
                return true;
            }
            if (this.#requires(target.schema, target.pointer, property, next)) {
                return true;
            }
        }
        return (
            Array.isArray(schema.allOf) &&
            schema.allOf.some((member, i) =>
                this.#requires(
                    member,
                    childPointer(childPointer(pointer, 'allOf'), i),
                    property,
                    next
                )
            )
        );
    }

    /**
     * Types for the type specific keywords of a schema without a `type` of its own or of a parent to apply to, which the
     * schemas applied beside it say: its `$ref`, or a schema its parents combine it with.
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @param scope - context inherited from parent schemas
     * @returns types of the nearest that says, or `null` if none do, or no keyword needs them
     */
    #impliedTypes(schema: SchemaObject, pointer: string, scope: Scope): readonly JsonType[] | null {
        if (Object.keys(schema).every(keyword => !typeKeywords.has(keyword))) {
            return null;
        }
        for (const applied of [...scope.schemas, { schema, pointer }].toReversed()) {
            const types = this.#appliedTypes(
                applied.schema as SchemaObject,
                applied.pointer,
                new Set()
            );
            if (types !== null) {
                return types;
            }
        }
        return null;
    }

    /**
     * Types every valid value of a schema has, as the schemas it applies say: its `$ref`, a member of `allOf`, or all
     * members of `anyOf` or `oneOf`.
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @param seen - schemas already checked, to stop at cycles
     * @returns types of the first that says, or `null` if none do
     */
    #appliedTypes(
        schema: SchemaObject,
        pointer: string,
        seen: ReadonlySet<string>
    ): readonly JsonType[] | null {
        const object = this.#inDialect(schema, pointer);
        const next = new Set([...seen, pointer]);
        const typesOf = (applied: LocatedSchema): readonly JsonType[] | null => {
            if (!isSchemaObject(applied.schema) || next.has(applied.pointer)) {
                return null;
            }
            const { type } = this.#inDialect(applied.schema, applied.pointer);
            if (type === undefined) {
                return this.#appliedTypes(applied.schema, applied.pointer, next);
            }
            const types: unknown[] = Array.isArray(type) ? type : [type];
            // Converting that schema reports an invalid type
            return types.length > 0 && types.every(name => isJsonType(name))
                ? [
                      ...types,
                      ...(applied.schema.nullable === true &&
                      this.#dialectOf(applied.pointer) === 'openapi-3.0'
                          ? (['null'] as const)
                          : []),
                  ]
                : null;
        };
        for (const applied of [
            ...this.#referenced(object, pointer),
            ...subschemas(object, pointer, 'allOf'),
        ]) {
            const types = typesOf(applied);
            if (types !== null) {
                return types;
            }
        }
        for (const keyword of ['anyOf', 'oneOf'] as const) {
            const branches = subschemas(object, pointer, keyword).map(branch => typesOf(branch));
            if (branches.length > 0 && branches.every(types => types !== null)) {
                return [...new Set(branches.flat())];
            }
        }
        return null;
    }

    /**
     * The schema a `$ref` refers to, if there is one. Converting the `$ref` reports one that can't be resolved.
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @returns the schema, or none
     */
    #referenced(schema: SchemaObject, pointer: string): LocatedSchema[] {
        if (schema.$ref === undefined) {
            return [];
        }
        try {
            return [this.#resolve(schema.$ref, childPointer(pointer, '$ref'))];
        } catch {
            return [];
        }
    }

    /**
     * Whether a schema says what a property is, itself or by a schema it applies to the same value: in `properties`, by
     * a pattern of `patternProperties`, or by an `additionalProperties` schema. Neither the lack of
     * `additionalProperties` nor `true` does, as they allow any property without saying so.
     *
     * @param located - schema to check
     * @param property - property name
     * @param seen - schemas already checked, to stop at cycles. Those this checks are added
     * @returns true if it declares the property
     */
    #declares(
        { pointer, schema: applied }: LocatedSchema,
        property: string,
        seen: Set<string>
    ): boolean {
        if (!isSchemaObject(applied) || seen.has(pointer)) {
            return false;
        }
        seen.add(pointer);
        const schema = this.#inDialect(applied, pointer);
        const { additionalProperties, patternProperties, properties } = schema;
        if (
            (isSchemaObject(properties) && Object.hasOwn(properties, property)) ||
            (isSchemaObject(patternProperties) &&
                Object.keys(patternProperties).some(pattern => canMatch(pattern, property))) ||
            (isSchemaObject(additionalProperties) && Object.keys(additionalProperties).length > 0)
        ) {
            return true;
        }
        // It allows no other property, whatever the schemas beside it declare
        if (isFalseSchema(additionalProperties)) {
            return false;
        }
        return [
            ...this.#referenced(schema, pointer),
            ...['allOf', 'anyOf', 'oneOf', 'dependentSchemas', 'dependencies'].flatMap(keyword =>
                subschemas(schema, pointer, keyword)
            ),
            ...['then', 'else'].map(keyword => ({
                pointer: childPointer(pointer, keyword),
                schema: schema[keyword],
            })),
        ].some(subschema => this.#declares(subschema, property, seen));
    }

    /**
     * Whether a schema or its parents declare a property, as {@link #declares} says.
     *
     * @param schemas - the parents, then the schema
     * @param property - property name
     * @returns true if one declares it
     */
    #isDeclared(schemas: readonly LocatedSchema[], property: string): boolean {
        const own = schemas.at(-1)!;
        const seen = new Set<string>();
        return isFalseSchema((own.schema as SchemaObject).additionalProperties)
            ? this.#declares(own, property, seen)
            : schemas.toReversed().some(schema => this.#declares(schema, property, seen));
    }

    /**
     * Record that the schema breaks a strict mode rule, once for each schema, which may be converted more than once.
     *
     * @param message - description of the problem
     * @param pointer - JSON Pointer to the offending schema or keyword
     */
    #strictError(message: string, pointer: string): void {
        if (this.#options.strict) {
            this.#violations.set(`${pointer} ${message}`, { message, pointer });
        }
    }

    /**
     * Run a conversion, then fail if the schema broke strict mode rules. A schema that is invalid or not supported stops
     * it, so the rules broken before that, if any, are what is reported.
     *
     * @param convert - converts the document
     * @returns its result
     * @throws {GeneverError} if the schema is invalid, breaks a strict mode rule, or is not supported
     */
    #checked<Result>(convert: () => Result): Result {
        let result: Result;
        try {
            result = convert();
        } catch (error) {
            if (error instanceof GeneverError) {
                this.#throwViolations();
            }
            throw error;
        }
        this.#throwViolations();
        return result;
    }

    #throwViolations(): void {
        const [first, ...rest] = this.#violations.values();
        if (first) {
            throw new GeneverStrictModeError([first, ...rest]);
        }
    }

    /**
     * Check every keyword is known and applies to the schema's types, and find the types the schema describes.
     *
     * @param schema - schema to check
     * @param pointer - JSON Pointer to the schema
     * @param scope - context inherited from parent schemas
     * @returns types of the schema, or `null` if it may be any type
     * @throws {GeneverInvalidSchemaError} if `type` is invalid
     * @throws {GeneverUnsupportedError} if a keyword is not supported
     */
    #types(schema: SchemaObject, pointer: string, scope: Scope): readonly JsonType[] | null {
        const types =
            readTypes(
                this.#isBesideRef(schema, 'type', pointer) ? undefined : schema.type,
                pointer
            ) ??
            scope.types ??
            this.#impliedTypes(schema, pointer, scope);
        let hasTypeKeyword = false;

        for (const keyword of visitOrder(schema)) {
            if (this.#checkKeyword(schema, keyword, pointer, types)) {
                hasTypeKeyword = true;
            }
        }

        // A schema without a type accepts every type. Its keywords constrain only their own,
        // so (outside strict mode, which requires a type) list every type for them to apply to
        return types ?? (hasTypeKeyword ? everyType : null);
    }

    /**
     * Check, in strict mode, that a keyword of a schema is known in its dialect, isn't ignored, and applies to one of
     * the schema's types.
     *
     * @param schema - schema with the keyword
     * @param keyword - keyword to check
     * @param pointer - JSON Pointer to the schema
     * @param types - types of the schema, or `null` if any
     * @returns true if it is a keyword of some types, which the dialect reads
     * @throws {GeneverUnsupportedError} if the keyword is not supported
     */
    #checkKeyword(
        schema: SchemaObject,
        keyword: string,
        pointer: string,
        types: readonly JsonType[] | null
    ): boolean {
        const keywordPointer = childPointer(pointer, keyword);
        if (this.#isBesideRef(schema, keyword, pointer)) {
            if (!keyword.startsWith('x-') && !besideRefKeywords.has(keyword)) {
                this.#strictError(
                    `Keyword "${keyword}" beside "$ref" is ignored in ${this.#olderDialect(pointer)!}`,
                    keywordPointer
                );
            }
            return false;
        }
        if (unsupportedKeywords.has(keyword)) {
            throw new GeneverUnsupportedError(`"${keyword}" is not supported`, {
                pointer: keywordPointer,
            });
        }
        const families = typeKeywords.get(keyword);
        if (
            this.#lacksNewer(keyword, pointer) ||
            (!families && !this.#isKnownKeyword(keyword, pointer))
        ) {
            if (!this.#options.allowKeywords.has(keyword)) {
                this.#strictError(`Unknown keyword "${keyword}"`, keywordPointer);
            }
            return false;
        }
        if (families) {
            this.#checkFamilies(keyword, families, types, keywordPointer);
        }
        return families !== undefined;
    }

    /**
     * In strict mode, check every `enum` and `const` value is of the schema's types.
     *
     * @param schema - schema with the keywords
     * @param pointer - JSON Pointer to the schema
     * @param types - types of the schema, or `null` if any
     */
    #checkValues(schema: SchemaObject, pointer: string, types: readonly JsonType[] | null): void {
        if (!types) {
            return;
        }
        const values = [
            ...(Array.isArray(schema.enum) ? (schema.enum as unknown[]) : []),
            ...(Object.hasOwn(schema, 'const') ? [schema.const] : []),
        ];
        for (const value of values) {
            const valueType = typeOfValue(value);
            if (types.every(type => !isApplicable(type, valueType))) {
                this.#strictError(
                    `${JSON.stringify(value)} is never valid, as it is not of the schema's type`,
                    pointer
                );
            }
        }
    }

    /**
     * Dialect of a schema: its OpenAPI file's, or else the document's.
     *
     * @param pointer - JSON Pointer to the schema
     * @returns the keywords' meaning to convert it by: JSON Schema 2020-12, or OpenAPI 3.0 or 3.1
     */
    #dialectOf(pointer: string): Dialect {
        const file = pointer.startsWith('#')
            ? null
            : this.#options.files.get(pointer.slice(0, pointer.indexOf('#')));
        return file?.dialect ?? this.#options.dialect;
    }

    /**
     * The dialect of a schema if it is one before JSON Schema 2019-09: OpenAPI 3.0 (based on draft-04), or a draft its
     * `$schema` (or a parent's) names.
     *
     * @param pointer - JSON Pointer to the schema
     * @returns name of the dialect, or `null` for 2020-12
     */
    #olderDialect(pointer: string): string | null {
        if (this.#dialectOf(pointer) === 'openapi-3.0') {
            return 'OpenAPI 3.0';
        }
        const draft = draftOf(this.#index!, pointer);
        return draft === 'draft-2020-12' ? null : draft;
    }

    /**
     * Whether a keyword is one JSON Schema added in 2019-09 or 2020-12 (see `newerKeywords`), which the schema's dialect
     * lacks: a draft before 2019-09, by its `$schema`, or OpenAPI 3.0.
     *
     * @param keyword - keyword of the schema
     * @param pointer - JSON Pointer to the schema
     * @returns true if the dialect lacks it
     */
    #lacksNewer(keyword: string, pointer: string): boolean {
        return newerKeywords.has(keyword) && this.#olderDialect(pointer) !== null;
    }

    /**
     * Whether a keyword is beside a `$ref` that replaces the whole schema, as it does before 2019-09, so validators of
     * the dialect ignore it: draft-04 (https://datatracker.ietf.org/doc/html/draft-pbryan-zyp-json-ref-03#section-3),
     * draft-06 (https://datatracker.ietf.org/doc/html/draft-wright-json-schema-01#section-8), draft-07
     * (https://json-schema.org/draft-07/draft-handrews-json-schema-01#rfc.section.8.3) and OpenAPI 3.0's Reference Object
     * (https://spec.openapis.org/oas/v3.0.3#reference-object). From 2019-09, `$ref` applies beside its siblings.
     *
     * @param schema - schema object
     * @param keyword - keyword of the schema
     * @param pointer - JSON Pointer to the schema
     * @returns true if validators of the dialect ignore it
     */
    #isBesideRef(schema: SchemaObject, keyword: string, pointer: string): boolean {
        return (
            keyword !== '$ref' && schema.$ref !== undefined && this.#olderDialect(pointer) !== null
        );
    }

    /**
     * A schema without the keywords validators of its dialect ignore: those it lacks (see `#lacksNewer`), and those
     * beside a `$ref` (see `#isBesideRef`).
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @returns the schema, or a copy without those keywords
     */
    #inDialect(schema: SchemaObject, pointer: string): SchemaObject {
        const isIgnored = (keyword: string): boolean =>
            this.#lacksNewer(keyword, pointer) || this.#isBesideRef(schema, keyword, pointer);
        const keywords = Object.keys(schema);
        return keywords.some(keyword => isIgnored(keyword))
            ? Object.fromEntries(
                  keywords
                      .filter(keyword => !isIgnored(keyword))
                      .map(keyword => [keyword, schema[keyword]])
              )
            : schema;
    }

    #isKnownKeyword(keyword: string, pointer: string): boolean {
        const dialect = this.#dialectOf(pointer);
        return (
            keyword.startsWith('x-') ||
            // Draft-04 names a schema's resource with `id`
            (keyword === 'id' && draftOf(this.#index!, pointer) === 'draft-04') ||
            genericKeywords.has(keyword) ||
            // Also in plain JSON Schema: Juniper emits it for discriminated `oneOf`s, and Ajv supports it
            keyword === 'discriminator' ||
            (dialect !== 'draft-2020-12' && openApiKeywords.has(keyword)) ||
            (dialect === 'openapi-3.0' && openApi30Keywords.has(keyword))
        );
    }

    #checkFamilies(
        keyword: string,
        families: readonly TypeFamily[],
        types: readonly JsonType[] | null,
        pointer: string
    ): void {
        const names = families.map(family => `"${family}"`).join(' or ');
        const expected = `"${keyword}" only applies to type ${names}`;
        if (!types) {
            this.#strictError(`${expected}, but the schema has no type`, pointer);
        } else if (types.every(type => families.every(family => !isApplicable(family, type)))) {
            const actual = types.map(type => `"${type}"`).join(', ');
            this.#strictError(`${expected}, not ${actual}`, pointer);
        }
    }

    #convert(schema: unknown, pointer: string, scope: Scope): TsType {
        if (schema === true) {
            return unknownType;
        }
        if (schema === false) {
            return neverType;
        }
        const read = readObject(schema, pointer);
        const types = this.#types(read, pointer, scope);
        const object = this.#inDialect(read, pointer);
        const isNullable = this.#isNullable(object, pointer);
        // Types of every value of the schema, which `enum`, `const` and subschemas constrain
        const valueTypeNames = types && isNullable ? [...types, 'null' as const] : types;
        this.#checkValues(object, pointer, valueTypeNames);
        if (object.discriminator !== undefined) {
            checkDiscriminator(object.discriminator, childPointer(pointer, 'discriminator'));
            this.#checkDiscriminatorUse(object, pointer);
        }
        const subScope: Scope = {
            properties: new Map([...scope.properties, ...this.#propertyTypes(object, pointer)]),
            unguarded: scope.unguarded,
            types: valueTypeNames,
            schemas: [...scope.schemas, { schema: object, pointer }],
        };

        // Without type specific keywords, a subschema adds nothing to the types it inherits
        const isTyped =
            object.type !== undefined ||
            Object.keys(object).some(keyword => typeKeywords.has(keyword));
        const parts: TsType[] = [
            isTyped && types
                ? union(types.map(type => this.#typed(object, pointer, type, subScope)))
                : unknownType,
            ...valueTypes(object, pointer),
            ...this.#compositions(object, pointer, subScope),
        ];
        if (object.$ref !== undefined) {
            parts.push(this.#reference(object.$ref, childPointer(pointer, '$ref'), scope));
        }

        const rejected = rejectedRequired(parts);
        let type =
            rejected === null
                ? intersection(parts)
                : this.#contradiction(
                      `Required property "${rejected}" is never valid, as another part of the schema doesn't allow it`,
                      pointer
                  );
        if (this.#isClosedUnevaluated(object, pointer) && !isOwnKeys(object)) {
            type = closeEvaluated(type);
        }
        if (object.not !== undefined) {
            type = this.#not(type, object.not, childPointer(pointer, 'not'), subScope);
        }
        return isNullable ? this.#nullable(object, pointer, type) : type;
    }

    /**
     * `allOf`, `anyOf`, `oneOf` and `if`/`then`/`else`.
     *
     * @param schema - schema with the keywords
     * @param pointer - JSON Pointer to the schema
     * @param scope - context for the subschemas
     * @returns types to intersect with the schema's type
     */
    #compositions(schema: SchemaObject, pointer: string, scope: Scope): TsType[] {
        const convertAll = (keyword: 'allOf' | 'anyOf' | 'oneOf'): TsType[] => {
            const keywordPointer = childPointer(pointer, keyword);
            return readSchemaArray(schema[keyword], keywordPointer).map((member, i) => {
                const memberPointer = childPointer(keywordPointer, i);
                const type = this.#convert(member, memberPointer, scope);
                return keyword === 'allOf'
                    ? type
                    : intersection([
                          type,
                          this.#mappedValues(schema, pointer, {
                              pointer: memberPointer,
                              schema: member,
                          }),
                      ]);
            });
        };
        return [
            ...(schema.allOf === undefined ? [] : convertAll('allOf')),
            ...(schema.anyOf === undefined ? [] : [union(convertAll('anyOf'))]),
            ...(schema.oneOf === undefined ? [] : [union(convertAll('oneOf'))]),
            this.#conditional(schema, pointer, scope),
        ];
    }

    /**
     * `if`/`then`/`else`: values matching `if` must match `then`, others must match `else`.
     *
     * @param schema - schema with the conditional
     * @param pointer - JSON Pointer to the schema
     * @param scope - context for the subschemas
     * @returns type of the conditional, or `unknown` without one
     */
    #conditional(schema: SchemaObject, pointer: string, scope: Scope): TsType {
        if (schema.if === undefined) {
            for (const keyword of ['then', 'else'] as const) {
                if (schema[keyword] !== undefined) {
                    this.#strictError(
                        `"${keyword}" has no effect without "if"`,
                        childPointer(pointer, keyword)
                    );
                }
            }
            return unknownType;
        }
        const branch = (keyword: 'else' | 'if' | 'then'): TsType =>
            schema[keyword] === undefined
                ? unknownType
                : this.#convert(schema[keyword], childPointer(pointer, keyword), scope);
        return union([intersection([branch('if'), branch('then')]), branch('else')]);
    }

    /**
     * Narrow a type by `not`, which removes the values its schema accepts: all of them if it accepts every value (`not:
     * {}` makes the type `never`), or its `null` and literal values. As a type only approximates some schemas (`oneOf`,
     * `pattern`), a `not` narrows only by a schema its type is exact for, and leaves the type as it is otherwise:
     * removing more than that schema accepts would reject valid values.
     *
     * @param type - type to narrow
     * @param not - value of the `not` keyword
     * @param pointer - JSON Pointer to the `not` keyword
     * @param scope - context for the subschema
     * @returns narrowed type
     */
    #not(type: TsType, not: unknown, pointer: string, scope: Scope): TsType {
        const notType = this.#convert(not, pointer, scope);
        const excluded = notType.kind === 'union' ? notType.members : [notType];
        if (!isExact(not, excluded)) {
            return type;
        }
        if (notType.kind === 'keyword' && notType.keyword === 'unknown') {
            return neverType;
        }
        return excluded.every(member => isExcludable(member)) ? exclude(type, excluded) : type;
    }

    /**
     * Whether a schema has OpenAPI 3.0's `nullable: true`, which adds `null` to its types.
     *
     * @param schema - schema object
     * @param pointer - JSON Pointer to the schema
     * @returns true if it is nullable
     * @throws {GeneverInvalidSchemaError} if `nullable` is not a boolean
     */
    #isNullable(schema: SchemaObject, pointer: string): boolean {
        if (this.#dialectOf(pointer) !== 'openapi-3.0' || schema.nullable === undefined) {
            return false;
        }
        if (typeof schema.nullable !== 'boolean') {
            throw new GeneverInvalidSchemaError('nullable must be a boolean', {
                pointer: childPointer(pointer, 'nullable'),
            });
        }
        return schema.nullable;
    }

    /**
     * Add `null` to the type of a nullable schema. An `enum` (or `const`) lists every value, so without `null` it
     * leaves `nullable` no effect, which is a strict mode error, as OpenAPI clarifies
     * (https://github.com/OAI/OpenAPI-Specification/blob/3.0.3/proposals/003_Clarify-Nullable.md).
     *
     * @param schema - schema with `nullable: true`
     * @param pointer - JSON Pointer to the schema
     * @param type - what its values other than `null` are
     * @returns type of all its values
     */
    #nullable(schema: SchemaObject, pointer: string, type: TsType): TsType {
        const isListed = [
            ...(Array.isArray(schema.enum) ? [(schema.enum as unknown[]).includes(null)] : []),
            ...(Object.hasOwn(schema, 'const') ? [schema.const === null] : []),
        ].every(Boolean);
        if (isListed) {
            return union([type, nullType]);
        }
        this.#strictError(
            '"nullable" has no effect, as the enum or const does not include null',
            childPointer(pointer, 'nullable')
        );
        return type;
    }

    /**
     * Type of the schema's values of one JSON type, constrained by that type's keywords.
     *
     * @param schema - schema whose keywords constrain the values
     * @param pointer - JSON Pointer to the schema
     * @param type - JSON type of the values
     * @param scope - context of the schema, including its own properties
     * @returns type of the values
     */
    #typed(schema: SchemaObject, pointer: string, type: JsonType, scope: Scope): TsType {
        if (type === 'string') {
            return this.#string(schema, pointer);
        }
        if (type === 'number' || type === 'integer') {
            return this.#number(schema, pointer, type);
        }
        if (type === 'array') {
            return this.#array(schema, pointer);
        }
        return type === 'object' ? this.#objectType(schema, pointer, scope) : primitiveTypes[type]!;
    }

    /**
     * A type no value can match, because the schema contradicts itself. Fails in strict mode.
     *
     * @param message - why no value can match
     * @param pointer - JSON Pointer to the schema
     * @returns `never`
     */
    #contradiction(message: string, pointer: string): TsType {
        // A mistake inside the schema may be why, and is the one to fix
        if (this.#violations.values().every(inside => !inside.pointer.startsWith(`${pointer}/`))) {
            this.#strictError(`${message}, so no value is valid`, pointer);
        }
        return neverType;
    }

    #string(schema: SchemaObject, pointer: string): TsType {
        const minLength = readCount(schema.minLength, childPointer(pointer, 'minLength')) ?? 0;
        const maxLength = readCount(schema.maxLength, childPointer(pointer, 'maxLength'));
        if (maxLength !== null && minLength > maxLength) {
            return this.#contradiction('"minLength" is greater than "maxLength"', pointer);
        }
        return schema.pattern === undefined
            ? stringType
            : patternType(readPattern(schema.pattern, childPointer(pointer, 'pattern')));
    }

    #number(schema: SchemaObject, pointer: string, type: 'integer' | 'number'): TsType {
        const read = (keyword: string): KeywordBound =>
            readBound(
                schema[keyword],
                childPointer(pointer, keyword),
                // OpenAPI 3.0 and draft-04 mark `minimum` and `maximum` exclusive with booleans
                (this.#dialectOf(pointer) === 'openapi-3.0' ||
                    draftOf(this.#index!, pointer) === 'draft-04') &&
                    keyword.startsWith('exclusive')
            );
        const lower = numberBound(read('minimum'), read('exclusiveMinimum'), 1);
        const upper = numberBound(read('maximum'), read('exclusiveMaximum'), -1);
        if (!lower || !upper) {
            return numberType;
        }

        // The integers nearest to each bound, within it
        const lowest = lower.exclusive ? Math.floor(lower.value) + 1 : Math.ceil(lower.value);
        const highest = upper.exclusive ? Math.ceil(upper.value) - 1 : Math.floor(upper.value);
        const isEmpty =
            type === 'integer'
                ? lowest > highest
                : lower.value > upper.value ||
                  (lower.value === upper.value && (lower.exclusive || upper.exclusive));
        return isEmpty
            ? this.#contradiction(`The minimum and maximum allow no ${type}`, pointer)
            : numberType;
    }

    #array(schema: SchemaObject, pointer: string): TsType {
        const minItems = readCount(schema.minItems, childPointer(pointer, 'minItems')) ?? 0;
        const maxItems = readCount(schema.maxItems, childPointer(pointer, 'maxItems'));
        const minContains = readCount(schema.minContains, childPointer(pointer, 'minContains'));
        const maxContains = readCount(schema.maxContains, childPointer(pointer, 'maxContains'));
        if (maxItems !== null && minItems > maxItems) {
            return this.#contradiction('"minItems" is greater than "maxItems"', pointer);
        }
        // `minContains` and `maxContains` only apply with `contains`
        if (
            maxContains !== null &&
            schema.contains !== undefined &&
            (minContains ?? 1) > maxContains
        ) {
            return this.#contradiction('"minContains" is greater than "maxContains"', pointer);
        }

        // Draft 2020-12 `prefixItems` + `items`, or the older array form of `items` + `additionalItems`
        const [prefixKeyword, restKeyword] = Array.isArray(schema.items)
            ? (['items', 'additionalItems'] as const)
            : (['prefixItems', 'items'] as const);
        const prefixPointer = childPointer(pointer, prefixKeyword);
        const prefix =
            schema[prefixKeyword] === undefined
                ? []
                : readSchemaArray(schema[prefixKeyword], prefixPointer).map((item, i) =>
                      this.#convert(item, childPointer(prefixPointer, i), emptyScope)
                  );
        const rest =
            schema[restKeyword] === undefined
                ? unknownType
                : this.#convert(
                      schema[restKeyword],
                      childPointer(pointer, restKeyword),
                      emptyScope
                  );

        const isRestNever = rest.kind === 'keyword' && rest.keyword === 'never';
        if (isRestNever && minItems > prefix.length) {
            return this.#contradiction(
                '"minItems" is greater than the number of "prefixItems", and "items" is false',
                pointer
            );
        }
        if (maxItems !== null && maxItems < prefix.length) {
            this.#strictError(
                `"maxItems" is less than the number of "${prefixKeyword}", so the last are never valid`,
                pointer
            );
        }
        // Up to `typedMinItems`, the items `minItems` requires beyond the prefix items are typed,
        // e.g. `[T, ...T[]]`. (Without `items`, more items than the prefix are a contradiction, above.)
        const required =
            minItems <= this.#options.typedMinItems
                ? Array.from({ length: Math.max(minItems - prefix.length, 0) }, () => rest)
                : [];
        // Items beyond `maxItems` can't be present, so with at most as many as the prefix items, there is no rest
        const isRestAbsent = isRestNever || (maxItems !== null && maxItems <= prefix.length);
        if (prefix.length === 0 && required.length === 0) {
            return isRestAbsent
                ? { kind: 'tuple', elements: [], rest: null }
                : { kind: 'array', element: rest };
        }
        return {
            kind: 'tuple',
            elements: [
                // Prefix items beyond `minItems` may be missing
                ...prefix.slice(0, maxItems ?? prefix.length).map((item, i) => ({
                    optional: i >= minItems,
                    type: item,
                })),
                ...required.map(type => ({ optional: false, type })),
            ],
            rest: isRestAbsent ? null : rest,
        };
    }

    /**
     * Types of the properties a schema declares.
     *
     * @param schema - schema with `properties`
     * @param pointer - JSON Pointer to the schema
     * @returns type of each property in `properties`
     */
    #propertyTypes(schema: SchemaObject, pointer: string): Map<string, TsType> {
        if (schema.properties === undefined) {
            return new Map();
        }
        const propertiesPointer = childPointer(pointer, 'properties');
        return new Map(
            visitEntries(readObject(schema.properties, propertiesPointer), (name, propertySchema) =>
                this.#convert(propertySchema, childPointer(propertiesPointer, name), emptyScope)
            )
        );
    }

    /**
     * Type of a schema's objects, from its properties, additional properties and dependents.
     *
     * @param schema - schema with object keywords
     * @param pointer - JSON Pointer to the schema
     * @param scope - context of the schema, including its own properties
     * @returns type of the objects
     */
    #objectType(schema: SchemaObject, pointer: string, scope: Scope): TsType {
        const propertySchemas = (schema.properties ?? {}) as SchemaObject;
        const required = readPropertyNames(schema.required, childPointer(pointer, 'required'));

        const properties: TsProperty[] = Object.entries(propertySchemas).map(
            ([name, propertySchema]) => ({
                name,
                doc: readDoc(propertySchema),
                optional: !required.includes(name),
                pointer: childPointer(childPointer(pointer, 'properties'), name),
                type: scope.properties.get(name)!,
            })
        );
        const undeclared = [...new Set(required)].filter(
            name => !Object.hasOwn(propertySchemas, name)
        );
        for (const name of undeclared) {
            // Declared by a parent schema, e.g. `required` in an `allOf` member
            const type = scope.properties.get(name);
            const isDeclaredElsewhere = !type && this.#isDeclared(scope.schemas, name);
            if (!type && !isDeclaredElsewhere) {
                this.#strictError(
                    `Required property "${name}" is not in "properties"`,
                    childPointer(pointer, 'required')
                );
            }
            properties.push({
                name,
                doc: null,
                optional: false,
                ...(isDeclaredElsewhere && { isDeclaredElsewhere }),
                type: type ?? unknownType,
            });
        }
        const contradiction = objectContradiction(schema, pointer, required, scope);
        if (contradiction !== null) {
            return this.#contradiction(contradiction, pointer);
        }

        const { index, everyKey, someKeys, typeOfKey } = this.#patternProperties(
            schema,
            pointer,
            properties
        );
        // `unevaluatedProperties: false` (or `{ "not": {} }`, the same) closes it as `additionalProperties: false` does,
        // where the keys other keywords evaluate are known statically: the other parts of the intersection keep the
        // properties they declare. Its schema is otherwise never read, so only `isFalseSchema` decides
        const isClosedUnevaluated = this.#isClosedUnevaluated(schema, pointer);
        // Absent, it allows any other key, as JSON Schema's default does. With `openObjects`, a type that declares keys
        // has an index signature for the rest, so a valid value always type-checks, where a type of only optional
        // properties would reject a value holding none of them (TypeScript's weak type check). Otherwise it has none,
        // as Juniper infers. One that declares none is `Record<string, unknown>` below. Beside a pattern that isn't a
        // template, it has the signature either way: TypeScript would apply one of the pattern's values to every key
        const absentAdditional =
            someKeys.length > 0 ||
            (this.#options.openObjects && (properties.length > 0 || index.length > 0))
                ? true
                : undefined;
        const additionalProperties =
            schema.additionalProperties ?? (isClosedUnevaluated ? false : absentAdditional);
        const nameKeys = this.#propertyNameKeys(schema, pointer);
        const others =
            additionalProperties === undefined
                ? null
                : this.#convert(
                      additionalProperties,
                      childPointer(pointer, 'additionalProperties'),
                      emptyScope
                  );
        // A pattern of every key leaves none for `additionalProperties`
        const value = everyKey ?? others;
        // An `additionalProperties` no value is valid for allows no other key, as `false` does, which behaves the same
        // as `{ "not": {} }` (https://json-schema.org/draft/2020-12/json-schema-core#section-4.3.2). So does a schema
        // whose keywords contradict each other. An index signature of `never` would take the properties' types instead
        const isClosed = value !== null && isNever(value) && everyKey === null;
        const closedReason = isClosed ? closedContradiction(schema, pointer) : null;
        if (closedReason !== null) {
            return this.#contradiction(closedReason, pointer);
        }
        for (const [i, property] of properties.entries()) {
            const own = undeclared.includes(property.name)
                ? (typeOfKey(property.name) ?? (isClosed ? null : others))
                : null;
            if (own !== null) {
                properties[i] = { ...property, type: intersection([property.type, own]) };
            }
        }
        if (value !== null && !isClosed) {
            // TypeScript applies an index signature to every key it matches, where the schema only
            // applies `additionalProperties` to keys nothing else covers. So it also allows their
            // values, or no object with one of those keys could have this type
            const patterns = [...index, ...someKeys];
            const indexValue =
                everyKey ??
                union([
                    value,
                    ...properties.map(property => property.type),
                    ...patterns.map(signature => signature.value),
                ]);
            for (const key of nameKeys) {
                if (key.kind !== 'literal') {
                    index.push({ key, value: indexValue });
                } else if (properties.every(property => property.name !== key.value)) {
                    // A literal key can't be an index signature, so it is an optional property. A pattern that matches
                    // it applies instead of `additionalProperties`, so it also allows the pattern's values, which
                    // TypeScript intersects it with where the pattern is a template
                    const name = key.value as string;
                    properties.push({
                        name,
                        doc: null,
                        optional: true,
                        type: union([
                            value,
                            ...(everyKey === null ? patterns : [])
                                .filter(signature => canMatchPattern(signature.key, name))
                                .map(signature => signature.value),
                        ]),
                    });
                }
            }
        } else if (someKeys.length > 0) {
            // The only other keys are those of the properties and the other patterns, and those the other parts of the
            // intersection declare where `unevaluatedProperties` allows them, which aren't known here
            index.push({
                key: stringType,
                value: isOwnKeys(schema)
                    ? union([
                          ...properties.map(property => property.type),
                          ...[...index, ...someKeys].map(signature => signature.value),
                      ])
                    : unknownType,
            });
        }

        // `additionalProperties` reads only `properties` and `patternProperties` of the same schema
        // (https://json-schema.org/draft/2020-12/json-schema-core#section-10.3.2.3), so a closed object rejects a
        // key only a dependent declares, as it does any other. `unevaluatedProperties` allows the keys of `allOf`
        // members and a `$ref` too, which its properties don't name
        const isAllowed =
            isClosed && isOwnKeys(schema)
                ? (name: string): boolean =>
                      properties.some(property => property.name === name) ||
                      index.some(signature => canMatchPattern(signature.key, name))
                : null;
        const dependents = this.#dependents(schema, pointer, scope, isAllowed);
        if (properties.length > 0 || index.length > 0) {
            // Its index signatures name every key it allows beyond its properties only when `additionalProperties`
            // or `unevaluatedProperties` closes it. Without, it allows keys it has no signature for, as does the
            // signature `openObjects` gives it
            return intersection([
                {
                    kind: 'object',
                    ...((schema.additionalProperties !== undefined || isClosedUnevaluated) && {
                        closed: isOwnKeys(schema) ? 'own' : 'evaluated',
                    }),
                    properties,
                    index,
                },
                ...dependents,
            ]);
        }
        if (isClosedUnevaluated && !isOwnKeys(schema)) {
            // It allows the keys the other parts evaluate, which keep their properties beside it: as `{}`, it leaves
            // their properties as they are, and only removes their index signatures
            return intersection([
                { kind: 'object', closed: 'evaluated', properties: [], index: [] },
                ...dependents,
            ]);
        }
        if (!isClosed && dependents.length > 0 && this.#options.openObjects) {
            // As above: the dependents declare keys, so with none of them an object needs the signature
            return intersection([
                {
                    kind: 'object',
                    properties: [],
                    index: [{ key: stringType, value: unknownType }],
                },
                ...dependents,
            ]);
        }
        const noProperties: TsType = {
            kind: 'object',
            closed: 'own',
            properties: [],
            index: [{ key: stringType, value: neverType }],
        };
        // `propertyNames: false` allows no keys, as `additionalProperties: false` does without properties
        return intersection([
            isClosed || nameKeys.length === 0 ? noProperties : objectType,
            ...dependents,
        ]);
    }

    /**
     * Keys `propertyNames` allows, as the keys of `additionalProperties`.
     *
     * @param schema - schema with `propertyNames`
     * @param pointer - JSON Pointer to the schema
     * @returns key types: `string`, template literals, or string literals
     */
    #propertyNameKeys(schema: SchemaObject, pointer: string): TsType[] {
        if (schema.propertyNames === undefined) {
            return [stringType];
        }
        const names = this.#convert(schema.propertyNames, childPointer(pointer, 'propertyNames'), {
            ...emptyScope,
            types: ['string'],
        });
        const members = names.kind === 'union' ? names.members : [names];
        return members.flatMap(member => {
            if (
                member.kind === 'template' ||
                (member.kind === 'literal' && typeof member.value === 'string')
            ) {
                return [member];
            }
            // Any other string type (e.g. an intersection of patterns) is as wide as `string`
            const isString =
                member.kind === 'intersection' ||
                (member.kind === 'keyword' &&
                    (member.keyword === 'string' || member.keyword === 'unknown'));
            return isString ? [stringType] : [];
        });
    }

    /**
     * `patternProperties`, by how well a type can say which keys each pattern matches. A pattern matching exactly one
     * key is added as that property.
     *
     * @param schema - schema with `patternProperties`
     * @param pointer - JSON Pointer to the schema
     * @param properties - properties of the schema, which exact patterns are added to
     * @returns the index signatures of patterns that are template literals; the type every key has, from the patterns all
     * keys match, or `null` without one; the signatures of the rest, keyed by `string`, which match only some keys; and
     * the type the patterns give a key, or `null` if none match it
     */
    #patternProperties(
        schema: SchemaObject,
        pointer: string,
        properties: TsProperty[]
    ): {
        readonly index: TsIndex[];
        readonly everyKey: TsType | null;
        readonly someKeys: readonly TsIndex[];
        readonly typeOfKey: (name: string) => TsType | null;
    } {
        if (schema.patternProperties === undefined) {
            return { index: [], everyKey: null, someKeys: [], typeOfKey: () => null };
        }
        const index: TsIndex[] = [];
        const everyKey: TsType[] = [];
        const someKeys: TsIndex[] = [];
        const patternPointer = childPointer(pointer, 'patternProperties');
        const entries = visitEntries(
            readObject(schema.patternProperties, patternPointer),
            (pattern, patternSchema) => {
                const keyPointer = childPointer(patternPointer, pattern);
                const key = patternType(readPattern(pattern, keyPointer));
                return {
                    key,
                    keyPointer,
                    value: this.#convert(patternSchema, keyPointer, emptyScope),
                };
            }
        );
        for (const [pattern, { key, keyPointer, value }] of entries) {
            if (canMatchEveryKey(pattern)) {
                everyKey.push(value);
            } else if (isStringKeyword(key)) {
                someKeys.push({ key, value });
            } else if (key.kind === 'literal') {
                const name = key.value as string;
                const declared = properties.findIndex(property => property.name === name);
                if (declared === -1) {
                    properties.push({
                        name,
                        doc: null,
                        optional: true,
                        pointer: keyPointer,
                        type: value,
                    });
                } else {
                    const property = properties[declared]!;
                    properties[declared] = {
                        pointer: keyPointer,
                        ...property,
                        type: intersection([property.type, value]),
                    };
                }
            } else {
                index.push({ key, value });
            }
        }
        return {
            index,
            someKeys,
            everyKey: everyKey.length > 0 ? intersection(everyKey) : null,
            typeOfKey: name => {
                const values = entries
                    .filter(([pattern]) => canMatch(pattern, name))
                    .map(([, { value }]) => value);
                return values.length > 0 ? intersection(values) : null;
            },
        };
    }

    /**
     * `dependentRequired` and `dependentSchemas` (or the older `dependencies`): when a property is present,
     * other properties are required, or another schema applies.
     *
     * A closed object rejects a key only a dependent declares (see {@link onlyKeys}), so a dependent that requires one
     * makes its property `?: never`, which strict mode reports, as the property looks allowed.
     *
     * @param schema - object schema with the keywords
     * @param pointer - JSON Pointer to the schema
     * @param scope - context of the schema, including its own properties
     * @param isAllowed - whether the closed object allows a key, or `null` if it isn't closed to its own keys
     * @returns types to intersect with the object
     */
    #dependents(
        schema: SchemaObject,
        pointer: string,
        scope: Scope,
        isAllowed: ((name: string) => boolean) | null
    ): TsType[] {
        const dependents: TsType[] = [];
        const objectScope: Scope = { ...scope, types: ['object'] };
        for (const keyword of ['dependentRequired', 'dependentSchemas', 'dependencies'] as const) {
            if (schema[keyword] === undefined) {
                continue;
            }
            const keywordPointer = childPointer(pointer, keyword);
            const entries = visitEntries(
                readObject(schema[keyword], keywordPointer),
                (name, dependent): TsType => {
                    const dependentPointer = childPointer(keywordPointer, name);
                    const isSchema =
                        keyword === 'dependentSchemas' ||
                        (keyword === 'dependencies' && !Array.isArray(dependent));
                    // Each once, as `required` reads them, where a property written twice doesn't compile
                    const required = isSchema
                        ? []
                        : [...new Set(readPropertyNames(dependent, dependentPointer))];
                    const present: TsType = isSchema
                        ? this.#convert(dependent, dependentPointer, objectScope)
                        : {
                              kind: 'object',
                              properties: required.map(requiredName => ({
                                  name: requiredName,
                                  doc: null,
                                  optional: false,
                                  type: scope.properties.get(requiredName) ?? unknownType,
                              })),
                              index: [],
                          };
                    if (isAllowed === null) {
                        return present;
                    }
                    const allowed = onlyKeys(present, isAllowed);
                    if (isAllowed(name) && isNever(allowed) && !isNever(present)) {
                        const rejected = required.find(requiredName => !isAllowed(requiredName));
                        this.#strictError(
                            rejected === undefined
                                ? `Property "${name}" is never valid, as its dependent schema requires a key the object doesn't allow`
                                : `Property "${name}" is never valid, as it requires "${rejected}", which the object doesn't allow`,
                            dependentPointer
                        );
                    }
                    return allowed;
                }
            );
            for (const [name, present] of entries) {
                const absent: TsType = {
                    kind: 'object',
                    properties: [{ name, doc: null, optional: true, type: neverType }],
                    index: [],
                };
                dependents.push(
                    union([isAllowed === null ? absent : onlyKeys(absent, isAllowed), present])
                );
            }
        }
        return dependents;
    }
}
