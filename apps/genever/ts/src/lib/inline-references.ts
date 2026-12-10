import type { TsIndex, TsProperty, TsTupleElement, TsType } from './ts-type.js';
import { closersOf, closeTo, hasReference, intersection, typeKey, union } from './ts-type.js';

/**
 * A type of the output, which references name.
 */
interface Named {
    readonly name: string;
    readonly type: TsType;
}

/**
 * Inline the named types of an intersection when a closed object, in a named type or beside one, changes another
 * member, as TypeScript has no closed object types for a reference to keep: `A & { b?: number }`, of a closed
 * `A = { a?: string }`, accepts `{ b: 1 }`, which the schema rejects. So the intersection is written as the types its
 * references name, closed as any other (see `closeTo`), which is `{ a?: string }`. An intersection that closing doesn't
 * change keeps its references, as they read better.
 *
 * Only the references at the top of the intersection (and of its unions and intersections, through the named types
 * they name) are inlined. A named type's property types stay as that type has them, rather than being rewritten again,
 * so a type that refers to itself through a property is inlined once, and every intersection is written the same,
 * whichever named type is rewritten first. A top-level reference never leads back to the type it is in, as such a
 * schema is converted in place (see `Converter#reference`), so resolving them ends.
 *
 * A required property a closed object rejects makes the intersection `never`, without the strict mode error the same
 * schemas give without the reference, as it is found after every schema is converted.
 *
 * @param types - every named type, as converted
 * @returns function that rewrites a type, given every named type
 */
export const inlineClosingReferences = (types: readonly Named[]): ((type: TsType) => TsType) => {
    const named = new Map(types.map(({ name, type }) => [name, type]));
    const resolved = new Map<string, TsType>();

    /**
     * The type, with each reference at its top replaced by the type it names, resolved the same way.
     *
     * @param type - member of an intersection
     * @returns type without references at its top
     */
    const resolve = (type: TsType): TsType => {
        if (type.kind === 'reference') {
            const existing = resolved.get(type.name);
            if (existing) {
                return existing;
            }
            // A reference in a converted type is to a named type
            const result = resolve(named.get(type.name)!);
            resolved.set(type.name, result);
            return result;
        }
        if (type.kind === 'union') {
            return union(type.members.map(member => resolve(member)));
        }
        return type.kind === 'intersection'
            ? intersection(type.members.map(member => resolve(member)))
            : type;
    };

    /**
     * Inline the references of an intersection, if closing changes one of its members.
     *
     * @param members - what is intersected, each rewritten already
     * @returns the intersection, with its references or written out
     */
    const inlineIntersection = (members: readonly TsType[]): TsType => {
        const kept: TsType = { kind: 'intersection', members };
        if (members.every(member => !hasReference(member))) {
            return kept;
        }
        const resolvedMembers = members.map(member => resolve(member));
        const flat = resolvedMembers.flatMap(member =>
            member.kind === 'intersection' ? member.members : member
        );
        const closers = closersOf(flat);
        const isChanged =
            closers.length > 0 &&
            flat.some(member => typeKey(closeTo(member, closers)) !== typeKey(member));
        return isChanged ? intersection(resolvedMembers) : kept;
    };

    /**
     * Rewrite every intersection of a type, at any depth.
     *
     * @param type - type to rewrite
     * @returns type with the references of each intersection inlined where closing changes it
     */
    const rewrite = (type: TsType): TsType => {
        if (type.kind === 'array') {
            return { ...type, element: rewrite(type.element) };
        }
        if (type.kind === 'intersection') {
            return inlineIntersection(type.members.map(member => rewrite(member)));
        }
        if (type.kind === 'object') {
            return {
                ...type,
                index: type.index.map(
                    (signature): TsIndex => ({ ...signature, value: rewrite(signature.value) })
                ),
                properties: type.properties.map(
                    (property): TsProperty => ({ ...property, type: rewrite(property.type) })
                ),
            };
        }
        if (type.kind === 'tuple') {
            return {
                ...type,
                elements: type.elements.map(
                    (element): TsTupleElement => ({ ...element, type: rewrite(element.type) })
                ),
                rest: type.rest && rewrite(type.rest),
            };
        }
        return type.kind === 'union'
            ? { ...type, members: type.members.map(member => rewrite(member)) }
            : type;
    };

    return rewrite;
};
