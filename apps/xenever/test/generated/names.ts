import { x } from 'xenever';

/**
 * The types `xsi:type` may select in place of `{http://www.w3.org/2001/XMLSchema}string`.
 */
const derivedFromString = (): x.Type[] => [Default];

/**
 * The type `{urn:example:names}line-item`.
 */
export interface LineItem {
    attributes: x.NoProperties;
    children: ({ name: 'sku'; value: string } | { name: 'note'; value: string })[];
}
export const LineItem: x.ComplexOf<'line-item', LineItem> = x.complex({
    name: 'line-item',
    namespace: 'urn:example:names',
    content: x.choice(
        [x.element('sku', x.token()), x.element('note', x.string(), { types: derivedFromString })],
        { maxOccurs: 'unbounded' }
    ),
    ordered: true,
});

/**
 * The type `{urn:example:names}default`.
 */
export type Default = string;
export const Default = x.named('default', x.string(), { namespace: 'urn:example:names' });

/**
 * The type `{urn:example:other}line-item`.
 */
export type LineItem_3 = number;
export const LineItem_3 = x.named(
    'line-item',
    x.double({ enumeration: [1.5, Number.POSITIVE_INFINITY] }),
    { namespace: 'urn:example:other' }
);

/**
 * The type `{urn:example:names}catalog`.
 */
export interface Catalog {
    attributes: x.NoProperties;
    children: {
        'line-item': LineItem[];
        default?: Default;
        other?: LineItem_3;
        count: bigint;
        tally?: bigint;
    };
}
export const Catalog: x.ComplexOf<'catalog', Catalog> = x.complex({
    name: 'catalog',
    namespace: 'urn:example:names',
    content: x.sequence([
        x.element('line-item', LineItem, { maxOccurs: 'unbounded' }),
        x.element('default', Default, { minOccurs: 0 }),
        x.element('other', LineItem_3, { minOccurs: 0 }),
        x.element('count', x.integer({ bigint: true }), { types: (): x.Type[] => [LineItem_2] }),
        x.element('tally', { ...x.integer({ bigint: true }), facets: {} }, { minOccurs: 0 }),
    ]),
});

/**
 * The type `{urn:example:names}line.item`.
 */
export type LineItem_2 = -5n | 9007199254740993n;
export const LineItem_2 = x.named(
    'line.item',
    x.long({ bigint: true, enumeration: ['-5', '9007199254740993'] }),
    { namespace: 'urn:example:names' }
);

/**
 * The element `{urn:example:names}catalog`.
 */
export type Catalog_2 = Catalog;
export const catalog: x.ElementSchema<'catalog', Catalog_2> = x.element('catalog', Catalog, {
    namespace: 'urn:example:names',
});

/**
 * The element `{urn:example:names}class`.
 */
export type Class = string;
export const class_2: x.ElementSchema<'class', Class> = x.element('class', x.string(), {
    namespace: 'urn:example:names',
    types: derivedFromString,
});

/**
 * The element `{urn:example:names}x`.
 */
export type X = LineItem_2;
export const x_2: x.ElementSchema<'x', X> = x.element('x', LineItem_2, {
    namespace: 'urn:example:names',
});
