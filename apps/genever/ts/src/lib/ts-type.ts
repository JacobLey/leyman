/**
 * Documentation attached to a generated type or property, rendered as JSDoc.
 */
export interface TsDoc {
    readonly deprecated: boolean;
    readonly description: string | null;
    /**
     * JSDoc tags, e.g. `{ name: 'default', text: '5' }` for `@default 5`.
     */
    readonly tags: readonly { readonly name: string; readonly text: string }[];
    readonly title: string | null;
}

/**
 * A schema's text for documentation: `null` unless it's a non-empty string.
 *
 * @param value - e.g. a `description` keyword's value
 * @returns the text, or `null`
 */
export const docText = (value: unknown): string | null =>
    typeof value === 'string' && value !== '' ? value : null;

export interface TsProperty {
    readonly doc: TsDoc | null;
    readonly name: string;
    readonly optional: boolean;
    /**
     * JSON Pointer to the property's schema, under `properties` (or `patternProperties`), if it has one.
     * Not part of the type: two properties differing only in this are the same.
     */
    readonly pointer?: string;
    /**
     * Whether another member of the intersection it is in declares its type, and this one only that it is required. So
     * it is `unknown` here, but for `undefined`, which TypeScript allows an optional property.
     */
    readonly isDeclaredElsewhere?: boolean;
    readonly type: TsType;
}

/**
 * Index signature. `key` is `string`, or a template literal for keys matching a pattern.
 */
export interface TsIndex {
    readonly key: TsType;
    readonly value: TsType;
}

export interface TsTupleElement {
    readonly optional: boolean;
    readonly type: TsType;
}

/**
 * Part of a template literal type: literal text, or any string.
 */
export type TsTemplatePart =
    | { readonly kind: 'string' }
    | { readonly kind: 'text'; readonly text: string };

/**
 * Minimal model of a TypeScript type, built from a schema and then printed.
 *
 * Building a model (rather than printing directly) lets types be simplified as they are combined,
 * e.g. `(string | null) & string` is generated as `string`, not left for TypeScript to reduce.
 */
export type TsType =
    | { readonly kind: 'array'; readonly element: TsType }
    | { readonly kind: 'intersection'; readonly members: readonly TsType[] }
    | {
          readonly kind: 'keyword';
          readonly keyword:
              | 'boolean'
              | 'never'
              | 'null'
              | 'number'
              | 'object'
              | 'string'
              | 'unknown';
      }
    | { readonly kind: 'literal'; readonly value: boolean | number | string }
    | {
          readonly kind: 'object';
          /**
           * How it limits the keys of an intersection it is in, as TypeScript has no closed object types. Absent, it
           * constrains only the keys it names, as a dependent's required properties do.
           *
           * - `own`: it allows no key that none of its properties and index signatures names, as the object of a
           *   schema with `additionalProperties` (which reads only the `properties` and `patternProperties` beside
           *   it), or a `const` object. Another member keeps only the properties and index signatures it allows.
           * - `evaluated`: it allows no key that no member of the intersection names, as the object of a schema
           *   with `unevaluatedProperties: false` beside `allOf` members or a `$ref`, whose keys it allows too.
           *   Another member keeps its properties, and only the index signatures it allows.
           */
          readonly closed?: 'evaluated' | 'own';
          /**
           * Keys of the index signatures a closed object dropped, as another member of an intersection doesn't allow
           * them (see {@link closeTo}). It still allows them, so it leaves them to the members it is intersected with.
           */
          readonly dropped?: readonly TsType[];
          readonly index: readonly TsIndex[];
          readonly properties: readonly TsProperty[];
      }
    | { readonly kind: 'reference'; readonly name: string }
    | { readonly kind: 'template'; readonly parts: readonly TsTemplatePart[] }
    | {
          readonly kind: 'tuple';
          readonly elements: readonly TsTupleElement[];
          readonly rest: TsType | null;
      }
    | { readonly kind: 'union'; readonly members: readonly TsType[] };

export const unknownType: TsType = { kind: 'keyword', keyword: 'unknown' };
export const neverType: TsType = { kind: 'keyword', keyword: 'never' };
export const stringType: TsType = { kind: 'keyword', keyword: 'string' };
export const numberType: TsType = { kind: 'keyword', keyword: 'number' };
export const booleanType: TsType = { kind: 'keyword', keyword: 'boolean' };
export const nullType: TsType = { kind: 'keyword', keyword: 'null' };
/**
 * Any object, printed as `Record<string, unknown>`.
 */
export const objectType: TsType = { kind: 'keyword', keyword: 'object' };

/**
 * Unions are distributed over intersections (`(A | B) & C` => `(A & C) | (B & C)`) to simplify them,
 * unless that would create more members than this.
 */
const maxDistributedMembers = 32;

/**
 * A key of a type's structure, the same for two types that are the same, whatever they were generated from.
 *
 * @param type - what to key, with or without the pointers of its properties
 * @returns key of its structure
 */
export const typeKey = (type: TsType): string =>
    JSON.stringify(type, (key, value: unknown) => (key === 'pointer' ? undefined : value));

const isKeyword = (type: TsType, keyword: TsType & { kind: 'keyword' }): boolean =>
    type.kind === 'keyword' && type.keyword === keyword.keyword;

/**
 * Whether a type holds no value, as the type of a schema no value is valid for: `false`, `{ "not": {} }`, or keywords
 * that contradict each other.
 *
 * @param type - type to check
 * @returns true if it is `never`
 */
export const isNever = (type: TsType): boolean => isKeyword(type, neverType);

/**
 * Which kind of JSON value a type describes, if it describes only one.
 * Two types of different classes never overlap, so their intersection is `never`.
 *
 * @param type - type to classify
 * @returns class of value, or `null` if unknown or mixed
 */
const valueClass = (
    type: TsType
): 'array' | 'boolean' | 'null' | 'number' | 'object' | 'string' | null => {
    if (type.kind === 'keyword') {
        const { keyword } = type;
        return keyword === 'never' || keyword === 'unknown' ? null : keyword;
    }
    if (type.kind === 'literal') {
        return typeof type.value as 'boolean' | 'number' | 'string';
    }
    if (type.kind === 'template') {
        return 'string';
    }
    if (type.kind === 'array' || type.kind === 'tuple') {
        return 'array';
    }
    if (type.kind === 'union') {
        // E.g. the branches of a `oneOf` of objects, so a sibling `type: "object"` is redundant.
        // Only objects with a required property: TypeScript lets primitives into `{}` or `{ a?: T }`
        const [first, ...rest] = type.members.map(member =>
            member.kind === 'object' && member.properties.every(property => property.optional)
                ? null
                : valueClass(member)
        );
        return first !== undefined && rest.every(memberClass => memberClass === first)
            ? first
            : null;
    }
    return type.kind === 'object' ? 'object' : null;
};

/**
 * Whether a type allows every value of its class, e.g. `string`, `unknown[]` or any object.
 *
 * @param type - type to check
 * @returns true if every value of the type's class is allowed
 */
const isClassTop = (type: TsType): boolean =>
    (type.kind === 'keyword' && valueClass(type) !== null) ||
    (type.kind === 'array' && isKeyword(type.element, unknownType));

/**
 * Create a union of types. Nested unions are flattened, duplicates removed,
 * and literals dropped when their primitive (e.g. `string`) is also a member.
 *
 * @param members - types to union
 * @returns union type, or its only member
 */
export const union = (members: readonly TsType[]): TsType => {
    const flat = members.flatMap(member => (member.kind === 'union' ? member.members : member));
    if (flat.some(member => isKeyword(member, unknownType))) {
        return unknownType;
    }
    const primitives: ReadonlySet<string | null> = new Set(
        flat.flatMap(member => (member.kind === 'keyword' ? member.keyword : []))
    );
    const seen = new Set<string>();
    const result: TsType[] = [];
    for (const member of flat) {
        // A lone member can't be a duplicate, and keying a large object serializes all of it
        const key = flat.length > 1 ? typeKey(member) : '';
        if (
            isKeyword(member, neverType) ||
            seen.has(key) ||
            ((member.kind === 'literal' || member.kind === 'template') &&
                primitives.has(valueClass(member)))
        ) {
            continue;
        }

        seen.add(key);
        result.push(member);
    }
    if (result.length === 0) {
        return neverType;
    }
    return result.length === 1 ? result[0]! : { kind: 'union', members: result };
};

/**
 * Whether a text matches a template literal type.
 *
 * @param parts - literal text and any strings, in order
 * @param text - string the template may hold
 * @returns true if the template's type holds the text
 */
const isInTemplate = (parts: readonly TsTemplatePart[], text: string): boolean => {
    const [part, ...rest] = parts;
    if (part === undefined) {
        return text === '';
    }
    if (part.kind === 'text') {
        return text.startsWith(part.text) && isInTemplate(rest, text.slice(part.text.length));
    }
    // Any string, so the rest may match from any position on
    for (let i = 0; i <= text.length; i++) {
        if (isInTemplate(rest, text.slice(i))) {
            return true;
        }
    }
    return false;
};

/**
 * Whether the key of a `patternProperties` index signature, as `patternType` reads its pattern, may match a name.
 *
 * @param key - template literal of the pattern, or `string` for one that isn't read as a template
 * @param name - property name
 * @returns false only if the pattern doesn't match the name
 */
export const canMatchPattern = (key: TsType, name: string): boolean =>
    key.kind !== 'template' || isInTemplate(key.parts, name);

/**
 * Keys of the index signatures of a closed object, and of those it dropped: all it allows beyond its properties, unless
 * it is closed to the keys the other members evaluate.
 *
 * @param object - closed object
 * @returns `string`, or template literals of patterns
 */
const allowedKeys = (object: TsType & { kind: 'object' }): TsType[] => [
    ...object.index.map(signature => signature.key),
    ...(object.dropped ?? []),
];

/**
 * Whether keys include one, or every key.
 *
 * @param keys - keys of index signatures
 * @param key - key of an index signature
 * @returns true if one of them is `string`, or the same key
 */
const hasKey = (keys: readonly TsType[], key: TsType): boolean =>
    keys.some(allowed => isKeyword(allowed, stringType) || typeKey(allowed) === typeKey(key));

/**
 * Merge object types of an intersection into one object type.
 * A key in both is required if required in either, and its type is the intersection of both.
 * It is closed when one of them is, keeping the properties and index signatures {@link closeTo} left: to its own keys
 * when one is, as they are all it allows.
 *
 * @param objects - object types to merge
 * @param isAllKeys - whether the merged object names all the keys the intersection allows, with no closed union beside
 * it
 * @returns single object type
 */
const mergeObjects = (
    objects: readonly (TsType & { kind: 'object' })[],
    isAllKeys: boolean
): TsType & { kind: 'object' } => {
    const properties = new Map<string, TsProperty>();
    for (const object of objects) {
        for (const property of object.properties) {
            const existing = properties.get(property.name);
            properties.set(
                property.name,
                existing
                    ? {
                          // The first pointer either has
                          ...(property.pointer !== undefined && { pointer: property.pointer }),
                          ...(existing.pointer !== undefined && { pointer: existing.pointer }),
                          doc: existing.doc ?? property.doc,
                          name: property.name,
                          optional: existing.optional && property.optional,
                          // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
                          type: intersection([existing.type, property.type]),
                      }
                    : property
            );
        }
    }
    const merged = properties.values().toArray();
    const index = objects.flatMap(object => object.index);
    const isOwn = objects.some(object => object.closed === 'own');
    // A dropped key stays allowed when each of the others allows it too
    const dropped = objects.flatMap(object =>
        (object.dropped ?? []).filter(key =>
            objects.every(
                other =>
                    other === object ||
                    other.closed === undefined ||
                    hasKey(allowedKeys(other), key)
            )
        )
    );
    return {
        kind: 'object',
        ...(isOwn
            ? { closed: 'own' as const }
            : objects.some(object => object.closed === 'evaluated') && {
                  closed: 'evaluated' as const,
              }),
        ...(dropped.length > 0 && { dropped }),
        // With no key, an index signature of `never` says so, as `{}` would allow any value. Unless a closed union
        // beside it allows the keys
        index:
            isOwn && isAllKeys && merged.length === 0 && index.length === 0
                ? [{ key: stringType, value: neverType }]
                : index,
        properties: merged,
    };
};

/**
 * What a closed member of an intersection allows beyond its properties, as {@link closerOf} reads it.
 */
interface Closer {
    readonly member: TsType;
    /**
     * Keys of its index signatures, and of those it dropped, which are all the keys it allows beyond its properties,
     * or those of the other members too when it is closed to the keys they evaluate.
     */
    readonly keys: readonly TsType[];
    /**
     * Whether it allows a key a property of another member has: one it names, when it is closed to its own keys, or
     * any, when it is closed to the keys the other members evaluate.
     */
    readonly isAllowed: (name: string) => boolean;
}

/**
 * Whether a closed object allows a key: by a property, or an index signature that may match it, unless its values are
 * `never`, or one it dropped.
 *
 * @param object - object closed to its own keys
 * @param name - key of a property
 * @returns true if a valid value may have the key
 */
const canHaveKey = (object: TsType & { kind: 'object' }, name: string): boolean =>
    object.properties.some(property => property.name === name) ||
    object.index.some(
        signature => !isKeyword(signature.value, neverType) && canMatchPattern(signature.key, name)
    ) ||
    (object.dropped ?? []).some(key => canMatchPattern(key, name));

/**
 * What a closed member of an intersection allows: a closed object, or a union of them, as of an `enum` of objects,
 * which allows a key any of them does. `null` when it isn't closed.
 *
 * @param type - member of an intersection
 * @returns what it allows, or `null`
 */
const closerOf = (type: TsType): Closer | null => {
    if (type.kind === 'object') {
        if (type.closed === undefined) {
            return null;
        }
        return {
            member: type,
            keys: allowedKeys(type),
            isAllowed: type.closed === 'own' ? name => canHaveKey(type, name) : () => true,
        };
    }
    if (type.kind !== 'union') {
        return null;
    }
    const closers: Closer[] = [];
    for (const member of type.members) {
        const closer = closerOf(member);
        if (closer === null) {
            return null;
        }
        closers.push(closer);
    }
    return {
        member: type,
        keys: closers.flatMap(closer => closer.keys),
        isAllowed: name => closers.some(closer => closer.isAllowed(name)),
    };
};

/**
 * The closed members of an intersection, as {@link closerOf} reads them.
 *
 * @param members - members of the intersection, none of which are intersections
 * @returns what each closed member allows
 */
export const closersOf = (members: readonly TsType[]): Closer[] =>
    members.flatMap(member => closerOf(member) ?? []);

/**
 * Remove from a member of an intersection the keys a closed member doesn't allow. TypeScript applies every index
 * signature a key matches, so a signature of keys the closed member also has one of (or one of every key) only narrows
 * them, but any other would allow keys the closed member doesn't: `{ [key: string]: unknown } & { a?: string }`
 * accepts `{ b: 1 }`, which the closed `{ a?: string }` doesn't. The intersection is closed when any member is, so
 * `{ "allOf": [{ "properties": { "a": {} } }, { "properties": { "a": {} }, "additionalProperties": false }] }` allows
 * only `a`. A member closed to its own keys also removes the properties it doesn't allow, as `additionalProperties`
 * reads only the `properties` beside it: an optional one is dropped, and a required one makes the member `never`. So
 * `{ "allOf": [{ "properties": { "a": {} }, "additionalProperties": false }, { "properties": { "b": {} } }] }` allows
 * only `a` too. A member closed to the keys the other members evaluate (`unevaluatedProperties`) leaves their
 * properties as they are. A closed member keeps the keys of the index signatures it drops, as it allows them itself: of
 * an object with `additionalProperties: true` beside a union of closed objects, the keys left are those of the union, not
 * only the properties beside `additionalProperties`.
 *
 * @param type - member of the intersection
 * @param closers - what each closed member allows, as {@link closerOf}
 * @returns the member, without the keys some closed member (other than itself) doesn't allow
 */
export const closeTo = (type: TsType, closers: readonly Closer[]): TsType => {
    const others = closers.filter(({ member }) => member !== type);
    if (type.kind === 'object') {
        const isKept = (signature: TsIndex): boolean =>
            others.every(({ keys }) => hasKey(keys, signature.key));
        const index = type.index.filter(signature => isKept(signature));
        const droppedKeys = type.index
            .filter(signature => !isKept(signature) && !isNever(signature.value))
            .map(signature => signature.key);
        const dropped = type.closed !== undefined &&
            droppedKeys.length > 0 && { dropped: [...(type.dropped ?? []), ...droppedKeys] };
        const isAllowed = (name: string): boolean => others.every(closer => closer.isAllowed(name));
        const properties = type.properties.filter(property => isAllowed(property.name));
        if (properties.length < type.properties.length) {
            return type.properties.some(property => !property.optional && !isAllowed(property.name))
                ? neverType
                : { ...type, properties, index, ...dropped };
        }
        return index.length === type.index.length ? type : { ...type, index, ...dropped };
    }
    if (type.kind === 'union') {
        return union(type.members.map(member => closeTo(member, others)));
    }
    return type.kind === 'intersection'
        ? // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
          intersection(type.members.map(member => closeTo(member, closers)))
        : type;
};

/**
 * The first property an object of an intersection requires that a member closed to its own keys doesn't allow, which
 * leaves the intersection no value. Only objects are read, not the branches of a union, of which another may hold.
 *
 * @param members - types to intersect
 * @returns name of the property, or `null` if there is none
 */
export const rejectedRequired = (members: readonly TsType[]): string | null => {
    const flat = members.flatMap(member =>
        member.kind === 'intersection' ? member.members : member
    );
    const closers = closersOf(flat);
    for (const member of flat) {
        if (member.kind !== 'object') {
            continue;
        }
        const rejected = member.properties.find(
            property =>
                !property.optional &&
                closers.some(closer => closer.member !== member && !closer.isAllowed(property.name))
        );
        if (rejected) {
            return rejected.name;
        }
    }
    return null;
};

/**
 * Whether a type is a reference, or a union or intersection with one.
 *
 * @param type - type to check
 * @returns true if a named type is part of it
 */
export const hasReference = (type: TsType): boolean =>
    type.kind === 'reference' ||
    ((type.kind === 'union' || type.kind === 'intersection') &&
        type.members.some(member => hasReference(member)));

/**
 * Close the objects closed to the keys of their intersection to their own keys, as {@link closeEvaluated} does.
 *
 * @param type - type without references
 * @returns the type, with those objects closed to their own keys
 */
const closeMerged = (type: TsType): TsType => {
    if (type.kind === 'object') {
        return type.closed === 'evaluated'
            ? // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
              intersection([{ ...type, closed: 'own' }])
            : type;
    }
    if (type.kind === 'union') {
        return union(type.members.map(member => closeMerged(member)));
    }
    return type.kind === 'intersection'
        ? // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
          intersection(type.members.map(member => closeMerged(member)))
        : type;
};

/**
 * Close the objects of a type that are closed to the keys the members of their intersection evaluate (see
 * `evaluated` of an object type) to their own keys, as every member is merged into them by now. Unless a reference
 * keeps a named type beside them, whose keys they allow but don't name: then the type is left as it is.
 *
 * @param type - type of a schema with `unevaluatedProperties`
 * @returns the type, with those objects closed to their own keys
 */
export const closeEvaluated = (type: TsType): TsType =>
    hasReference(type) ? type : closeMerged(type);

/**
 * Leave out of a type's objects the properties a closed object beside it doesn't allow, as in a valid value its key can
 * never be present: an optional one is dropped, and a required one makes its object `never`. A `$ref` keeps its named
 * type, as other types use it too, until `inlineClosingReferences` writes it out beside the closed object.
 *
 * @param type - type intersected with the closed object, such as the schema of one of its dependents
 * @param isAllowed - whether the closed object allows a key, by a property or an index signature
 * @returns type of only the keys the closed object allows
 */
export const onlyKeys = (type: TsType, isAllowed: (name: string) => boolean): TsType => {
    if (type.kind === 'object') {
        const properties = type.properties.filter(property => isAllowed(property.name));
        if (properties.length === type.properties.length) {
            return type;
        }
        return type.properties.some(property => !property.optional && !isAllowed(property.name))
            ? neverType
            : { ...type, properties };
    }
    if (type.kind === 'union') {
        return union(type.members.map(member => onlyKeys(member, isAllowed)));
    }
    return type.kind === 'intersection'
        ? // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
          intersection(type.members.map(member => onlyKeys(member, isAllowed)))
        : type;
};

/**
 * Merge the arrays of an intersection (and at most one tuple) into one, intersecting their items,
 * e.g. `string[] & [unknown, ...unknown[]]` => `[string, ...string[]]`.
 * Two tuples are left as an intersection.
 *
 * @param members - members of an intersection
 * @returns members, with the arrays merged
 */
const mergeArrays = (members: TsType[]): TsType[] => {
    const arrays = members.filter(member => member.kind === 'array');
    const tuples = members.filter(member => member.kind === 'tuple');
    const [tuple] = tuples;
    if (arrays.length === 0 || tuples.length > 1 || (!tuple && arrays.length === 1)) {
        return members;
    }
    // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
    const element = intersection(arrays.map(array => array.element));
    const merged: TsType = tuple
        ? {
              kind: 'tuple',
              elements: tuple.elements.map(item => ({
                  optional: item.optional,
                  // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
                  type: intersection([item.type, element]),
              })),
              // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `intersection` and this function call each other
              rest: tuple.rest && intersection([tuple.rest, element]),
          }
        : { kind: 'array', element };
    return [
        ...members.filter(member => member.kind !== 'array' && member.kind !== 'tuple'),
        merged,
    ];
};

/**
 * Intersect types whose members are not unions.
 *
 * @param members - types to intersect, none of which are unions
 * @returns intersection type, or its only member
 */
const intersectFlat = (members: readonly TsType[]): TsType => {
    if (members.some(member => isKeyword(member, neverType))) {
        return neverType;
    }
    const classes = new Set(
        members.map(member => valueClass(member)).filter(memberClass => memberClass !== null)
    );
    if (classes.size > 1) {
        return neverType;
    }
    const closers = closersOf(members);
    const closedMembers =
        closers.length === 0 ? members : members.map(member => closeTo(member, closers));
    // A member that requires a key a closed member rejects
    if (closedMembers.some(member => isKeyword(member, neverType))) {
        return neverType;
    }

    const seen = new Set<string>();
    const others: TsType[] = [];
    const objects: (TsType & { kind: 'object' })[] = [];
    const literals: (TsType & { kind: 'literal' })[] = [];
    for (const member of closedMembers) {
        // A lone member can't be a duplicate, and keying a large object serializes all of it
        const key = closedMembers.length > 1 ? typeKey(member) : '';
        if (isKeyword(member, unknownType) || seen.has(key)) {
            continue;
        }

        seen.add(key);
        if (member.kind === 'object') {
            objects.push(member);
        } else if (member.kind === 'literal') {
            literals.push(member);
        } else {
            others.push(member);
        }
    }
    if (literals.length > 1) {
        // Literals are only equal if they are the same key
        return neverType;
    }
    // A type that allows every value of its class (e.g. `string` or `unknown[]`)
    // is redundant next to a narrower type of the same class, e.g. `string & 'a'`
    const isAllKeys = closers.every(({ member }) => member.kind === 'object');
    const merged = objects.length > 0 ? mergeObjects(objects, isAllKeys) : null;
    const kept = [
        // An object of no keys beside a closed union of objects, such as of an `enum`, adds nothing to it
        ...(merged && (isAllKeys || merged.properties.length > 0 || merged.index.length > 0)
            ? [merged]
            : []),
        ...literals,
        ...others,
    ];
    const narrowed = mergeArrays(
        kept.filter(
            member =>
                !(
                    isClassTop(member) &&
                    kept.some(other => other !== member && valueClass(other) === valueClass(member))
                )
        )
    );

    if (narrowed.length === 0) {
        return unknownType;
    }
    return narrowed.length === 1 ? narrowed[0]! : { kind: 'intersection', members: narrowed };
};

/**
 * Create an intersection of types. Nested intersections are flattened, `unknown` dropped,
 * and unions distributed when small enough, so impossible combinations reduce to `never`.
 *
 * @param members - types to intersect
 * @returns intersection type, or a union of intersections
 */
export const intersection = (members: readonly TsType[]): TsType => {
    const flat = members.flatMap(member =>
        member.kind === 'intersection' ? member.members : member
    );
    const unions = flat.filter(member => member.kind === 'union');
    const combinations = unions.reduce((count, member) => count * member.members.length, 1);
    // Only primitives and arrays reduce when distributed, e.g. `(string | null) & string` => `string`.
    // Objects would only be repeated in each member, e.g. `{ a: string } & ({ b?: never } | { c: number })`
    const canReduce = [...flat, ...unions.flatMap(member => member.members)].some(member => {
        const memberClass = valueClass(member);
        return memberClass !== null && memberClass !== 'object';
    });
    if (
        !canReduce ||
        unions.length === 0 ||
        // A single union only distributes over the other members, which never grows the type
        (unions.length > 1 && combinations > maxDistributedMembers)
    ) {
        return intersectFlat(flat);
    }
    const nonUnions = flat.filter(member => member.kind !== 'union');
    let distributed: TsType[][] = [nonUnions];
    for (const member of unions) {
        distributed = distributed.flatMap(combination =>
            member.members.map(option => [...combination, option])
        );
    }
    return union(distributed.map(combination => intersection(combination)));
};

/**
 * Remove members of a union that are exactly one of `excluded`.
 * Used for `not`, where only an exact match can be removed safely.
 *
 * @param type - type to remove from
 * @param excluded - types to remove
 * @returns type without the excluded members
 */
export const exclude = (type: TsType, excluded: readonly TsType[]): TsType => {
    const keys = new Set(excluded.map(member => typeKey(member)));
    const members = type.kind === 'union' ? type.members : [type];
    return union(members.filter(member => !keys.has(typeKey(member))));
};
