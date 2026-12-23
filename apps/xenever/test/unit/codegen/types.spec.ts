import type { StandardSchemaV1 } from '@standard-schema/spec';
import type * as names from '#test/generated/names.js';
import type * as order from '#test/generated/order.js';
import type * as pom from '#test/generated/pom.js';
import type * as tree from '#test/generated/tree.js';
import { expectTypeOf } from 'expect-type';
import { suite, test } from 'mocha-chain';
import { x } from 'xenever';
import * as content from '#test/generated/content.js';
import * as shapes from '#test/generated/shapes.js';

/**
 * Types a declaration's value, to assert on it.
 *
 * @param declaration - an element declaration or a type
 * @returns the declaration itself at runtime, typed as the value `parse` would return
 */
const inferred = <T>(declaration: T): x.Infer<T> => declaration as never;

// Each printed type of an element must be the type the builders infer for it. The type check of this file is
// the test; the runtime part only builds the declarations compared and gives each check a name in the report. The
// printed types of named types are compared in `test/integration/consumer.spec.ts`.
suite('Generated types', () => {
    test('Are a string for a simple type enumerated by value', () => {
        expectTypeOf<x.Infer<typeof order.Holiday>>().toEqualTypeOf<order.Holiday>();
        expectTypeOf<order.Holiday>().toEqualTypeOf<string>();
    });

    // A generated element const is annotated with its printed type, so `x.Infer` of the const only reads that
    // annotation back. Each printed element type is instead compared with `x.Infer` of the element declared
    // again here from the XSD: through its named type's const, or built anew when its type is anonymous.
    test('Are what parse returns for an element with a named type', () => {
        expectTypeOf<
            x.Infer<typeof order.PurchaseOrderType>
        >().toEqualTypeOf<order.PurchaseOrder>();
        expectTypeOf<x.Infer<typeof tree.Node>>().toEqualTypeOf<tree.Tree>();
        expectTypeOf<x.Infer<typeof names.Catalog>>().toEqualTypeOf<names.Catalog_2>();
        expectTypeOf<x.Infer<typeof names.LineItem_2>>().toEqualTypeOf<names.X>();
        expectTypeOf<names.X>().toEqualTypeOf<-5n | 9_007_199_254_740_993n>();
        expectTypeOf<x.Infer<typeof pom.Model>>().toEqualTypeOf<pom.Project>();
    });

    test('Are what parse returns for an element with an anonymous type', () => {
        const comment = x.element('comment', x.string(), {
            namespace: 'urn:example:order',
            nillable: true,
        });
        expectTypeOf(inferred(comment)).toEqualTypeOf<order.Comment>();

        const className = x.element('class', x.string(), { namespace: 'urn:example:names' });
        expectTypeOf(inferred(className)).toEqualTypeOf<names.Class>();

        const anything = x.element(
            'anything',
            x.complex({
                name: 'anyType',
                namespace: 'http://www.w3.org/2001/XMLSchema',
                mixed: true,
                attributes: [x.anyAttribute()],
                content: x.sequence([x.any({ minOccurs: 0, maxOccurs: 'unbounded' })]),
            }),
            { namespace: 'urn:example:content' }
        );
        expectTypeOf(inferred(anything)).toEqualTypeOf<content.Anything>();

        const contentElement = x.element(
            'content',
            x.complex({
                content: x.sequence([
                    x.element('repeated', content.Repeated),
                    x.element('branches', content.Branches),
                    x.element('shapes', content.Shapes, { maxOccurs: 2 }),
                    x.element('mixed', content.Mixed),
                    x.element('odd', content.Odd, { maxOccurs: 'unbounded' }),
                    x.element('positive', content.Positive, { default: '1.5' }),
                    x.element('length', content.Length),
                    x.element('values', content.Values),
                    x.element('empty', x.complex(), { nillable: true }),
                ]),
            }),
            { namespace: 'urn:example:content' }
        );
        expectTypeOf(inferred(contentElement)).toEqualTypeOf<content.Content>();

        // The recursive reference needs an annotation, so only the outer level is inferred.
        const outline = x.element(
            'outline',
            x.complex({
                content: x.sequence([
                    x.element('title', x.string()),
                    x.lazy((): x.ElementOf<'outline', tree.Outline> => outline, {
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                    }),
                ]),
            })
        );
        expectTypeOf(inferred(outline)).toEqualTypeOf<tree.Outline>();
    });

    test('Are what parse returns for substitution groups and types an xsi:type selects', () => {
        const namespace = 'urn:example:shapes';
        const drawing = x.element(
            'drawing',
            x.complex({
                content: x.sequence([
                    x.choice([
                        x.element('label', x.string(), { namespace }),
                        x.element('title', x.token(), { namespace }),
                    ]),
                    x.choice(
                        [
                            x.element('circle', shapes.Circle, {
                                namespace,
                                types: () => [shapes.Ring, shapes.Dot],
                            }),
                            x.element('square', shapes.Square, { namespace }),
                        ],
                        { minOccurs: 0, maxOccurs: 'unbounded' }
                    ),
                    x.element('outline', shapes.Shape, {
                        namespace,
                        minOccurs: 0,
                        types: () => [
                            shapes.Circle,
                            shapes.Ring,
                            shapes.Dot,
                            shapes.Group,
                            shapes.Square,
                        ],
                    }),
                    x.element('hole', shapes.Circle, {
                        namespace,
                        minOccurs: 0,
                        maxOccurs: 'unbounded',
                        types: () => [shapes.Ring],
                    }),
                ]),
            }),
            { namespace }
        );
        expectTypeOf(inferred(drawing)).toEqualTypeOf<shapes.Drawing>();
        expectTypeOf(
            inferred(
                x.element('circle', shapes.Circle, {
                    namespace,
                    types: () => [shapes.Ring, shapes.Dot],
                })
            )
        ).toEqualTypeOf<shapes.Circle_2>();
        expectTypeOf(
            inferred(
                x.element('shape', shapes.Shape, {
                    namespace,
                    abstract: true,
                    types: () => [shapes.Circle],
                })
            )
        ).toEqualTypeOf<shapes.Shape_2>();
        expectTypeOf<shapes.Shape_2>().toBeNever();
    });

    test('Are what x.Infer gives for the shapes fixture', () => {
        expectTypeOf<x.Infer<typeof shapes.Shape>>().toEqualTypeOf<shapes.Shape>();
        expectTypeOf<x.Infer<typeof shapes.Ring>>().toEqualTypeOf<shapes.Ring>();
        expectTypeOf<x.Infer<typeof shapes.Dot>>().toEqualTypeOf<shapes.Dot>();
        // A group holds shapes, a group among them: its const reads the value of each from the annotation.
        expectTypeOf<x.Infer<typeof shapes.Group>>().toEqualTypeOf<shapes.Group>();
    });

    test('Read their printed type back from the annotation', () => {
        expectTypeOf<x.Infer<typeof order.purchaseOrder>>().toEqualTypeOf<order.PurchaseOrder>();
        expectTypeOf<x.Infer<typeof tree.outline>>().toEqualTypeOf<tree.Outline>();
    });

    test('Are Standard Schemas parsing a string into the element type', () => {
        expectTypeOf<typeof order.purchaseOrder>().toExtend<
            StandardSchemaV1<string, order.PurchaseOrder>
        >();
        expectTypeOf<
            StandardSchemaV1.InferOutput<typeof order.purchaseOrder>
        >().toEqualTypeOf<order.PurchaseOrder>();
        expectTypeOf<
            StandardSchemaV1.InferInput<typeof order.purchaseOrder>
        >().toEqualTypeOf<string>();
        expectTypeOf<
            StandardSchemaV1.InferOutput<typeof tree.outline>
        >().toEqualTypeOf<tree.Outline>();
    });
});
