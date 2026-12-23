import type { TsDoc, TsIndex, TsType } from './ts-type.js';
import { typeKey } from './ts-type.js';

const indentWidth = 4;
const indentUnit = ' '.repeat(indentWidth);

const identifier = /^[$A-Z_a-z][\w$]*$/v;

/**
 * Binding strength of a printed type, so members are wrapped in parentheses when needed.
 * e.g. a union inside an array must be printed as `(A | B)[]`.
 */
const precedence = {
    union: 0,
    intersection: 1,
    primary: 2,
} as const;
type Precedence = (typeof precedence)[keyof typeof precedence];

/**
 * A property's name in printed source, and the JSON Pointer to its schema.
 */
export interface PrintedName {
    /**
     * The name as printed, quoted if it isn't an identifier.
     */
    readonly name: string;
    readonly pointer: string;
    /**
     * Index of the name in the printed text.
     */
    readonly start: number;
}

/**
 * Printed source, with where each property name that has a pointer is.
 */
export interface Printed {
    readonly names: readonly PrintedName[];
    readonly text: string;
}

type Part = string | Printed;

type PrintType = (type: TsType, indent: string, minimum?: Precedence) => Printed;

/**
 * Concatenate printed parts, moving each name to its index in the result.
 * Takes an array, rather than spreading parts as arguments, as an object may have more properties than a call
 * has room for arguments.
 *
 * @param parts - text, or printed source
 * @returns printed source of all the parts
 */
const concat = (parts: readonly Part[]): Printed => {
    let text = '';
    const names: PrintedName[] = [];
    for (const part of parts) {
        if (typeof part === 'string') {
            text += part;
        } else {
            for (const name of part.names) {
                names.push({ ...name, start: name.start + text.length });
            }
            text += part.text;
        }
    }
    return { names, text };
};

const join = (parts: readonly Part[], separator: string): Printed =>
    concat(parts.flatMap((part, i) => (i > 0 ? [separator, part] : [part])));

/**
 * Print documentation as a JSDoc comment.
 *
 * @param doc - documentation, if any
 * @param indent - indentation of the documented line
 * @returns JSDoc comment followed by a newline and indentation, or empty if there is nothing to document
 */
export const printDoc = (doc: TsDoc | null, indent: string): string => {
    if (!doc) {
        return '';
    }
    const paragraphs = [doc.title, doc.description].filter(text => text !== null);
    const tags = [
        ...doc.tags.map(tag => `@${tag.name} ${tag.text}`),
        ...(doc.deprecated ? ['@deprecated'] : []),
    ];
    const lines = [
        ...paragraphs.flatMap((text, i) => [...(i > 0 ? [''] : []), ...text.split('\n')]),
        // A blank line between the description and its tags
        ...(paragraphs.length > 0 && tags.length > 0 ? [''] : []),
        ...tags,
    ];
    const body = lines
        .map(line => {
            // `*/` would end the comment early
            const escaped = line.replaceAll('*/', String.raw`*\/`);
            return line ? `${indent} * ${escaped}` : `${indent} *`;
        })
        .join('\n');
    return `/**\n${body}\n${indent} */\n${indent}`;
};

const printPropertyName = (name: string): string =>
    identifier.test(name) ? name : JSON.stringify(name);

const escapeTemplateText = (text: string): string =>
    text.replaceAll('\\', '\\\\').replaceAll('`', '\\`').replaceAll('${', '\\${');

const isUnknown = (type: TsType): boolean => type.kind === 'keyword' && type.keyword === 'unknown';

/**
 * Index signatures whose value is not `unknown` are printed as separate objects, intersected with the properties.
 * Within one object, TypeScript would require every property to match the index signature,
 * which a schema does not (e.g. `properties` alongside a different `additionalProperties`).
 *
 * @param type - object with properties and index signatures
 * @returns object types to intersect
 */
const splitObject = (type: TsType & { kind: 'object' }): (TsType & { kind: 'object' })[] => {
    const unknownIndex = type.index.filter(
        index => isUnknown(index.value)
    );
    // One of each key, as TypeScript rejects a duplicate index signature (`patternProperties` and an
    // `additionalProperties` that both allow anything, under any key)
    const inline = unknownIndex.filter(
        (index, position) =>
            unknownIndex.findIndex(other => typeKey(other.key) === typeKey(index.key)) === position
    );
    const separate = type.index.filter(index => !unknownIndex.includes(index));
    if (separate.length === 0) {
        return [{ kind: 'object', properties: type.properties, index: inline }];
    }
    return [
        ...(type.properties.length > 0 || inline.length > 0
            ? [{ kind: 'object' as const, properties: type.properties, index: inline }]
            : []),
        ...separate.map(index => ({ kind: 'object' as const, properties: [], index: [index] })),
    ];
};

const precedenceOf = (type: TsType): Precedence => {
    if (type.kind === 'union') {
        return precedence.union;
    }
    return type.kind === 'intersection' || (type.kind === 'object' && splitObject(type).length > 1)
        ? precedence.intersection
        : precedence.primary;
};

const printObject = (type: TsType & { kind: 'object' }, indent: string, print: PrintType): Part => {
    const inner = indent + indentUnit;
    const printIndex = (index: TsIndex): Printed =>
        concat(['[key: ', print(index.key, inner), ']: ', print(index.value, inner), ';']);
    const lines = [
        ...type.properties.map(property => {
            const name = printPropertyName(property.name);
            return concat([
                inner,
                printDoc(property.doc, inner),
                property.pointer === undefined
                    ? name
                    : { names: [{ name, pointer: property.pointer, start: 0 }], text: name },
                property.optional ? '?' : '',
                ': ',
                // Unlike `unknown`, `{}` leaves `undefined` out of the optional property it is intersected with
                property.isDeclaredElsewhere === true && isUnknown(property.type)
                    ? '{} | null'
                    : print(property.type, inner),
                ';',
            ]);
        }),
        ...type.index.map(index => concat([inner, printIndex(index)])),
    ];
    return lines.length > 0 ? concat(['{\n', join(lines, '\n'), `\n${indent}}`]) : '{}';
};

/**
 * Print each kind of type, without parentheses. Nested types are printed with `print`.
 */
const printers: {
    [Kind in TsType['kind']]: (
        type: TsType & { kind: Kind },
        indent: string,
        print: PrintType
    ) => Part;
} = {
    keyword: type => (type.keyword === 'object' ? 'Record<string, unknown>' : type.keyword),
    literal: type => JSON.stringify(type.value),
    reference: type => type.name,
    template: type => {
        const parts = type.parts.map(part =>
            part.kind === 'string' ? `\${string}` : escapeTemplateText(part.text)
        );
        return `\`${parts.join('')}\``;
    },
    array: (type, indent, print) => concat([print(type.element, indent, precedence.primary), '[]']),
    tuple: (type, indent, print) => {
        const elements = type.elements.map(element =>
            element.optional
                ? concat([print(element.type, indent, precedence.primary), '?'])
                : print(element.type, indent)
        );
        if (type.rest) {
            elements.push(concat(['...', print(type.rest, indent, precedence.primary), '[]']));
        }
        return concat(['[', join(elements, ', '), ']']);
    },
    object: (type, indent, print) =>
        join(
            splitObject(type).map(object => printObject(object, indent, print)),
            ' & '
        ),
    union: (type, indent, print) =>
        join(
            type.members.map(member => print(member, indent, precedence.intersection)),
            ' | '
        ),
    intersection: (type, indent, print) =>
        join(
            type.members.map(member => print(member, indent, precedence.intersection)),
            ' & '
        ),
};

/**
 * Print a type as TypeScript source.
 *
 * @param type - type to print
 * @param indent - indentation of the line the type starts on
 * @param minimum - parenthesize the type if it binds weaker than this
 * @returns TypeScript source of the type, and where each property name with a pointer is in it
 */
export const printType = (
    type: TsType,
    indent = '',
    minimum: Precedence = precedence.union
): Printed => {
    // Each printer only accepts its own kind, which `type.kind` guarantees
    const printer = printers[type.kind] as (type: TsType, indent: string, print: PrintType) => Part;
    const printed = printer(type, indent, printType);
    if (precedenceOf(type) < minimum) {
        return concat(['(', printed, ')']);
    }
    return typeof printed === 'string' ? { names: [], text: printed } : printed;
};
