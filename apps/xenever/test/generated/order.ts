import { x } from 'xenever';

/**
 * The types `xsi:type` may select in place of `{http://www.w3.org/2001/XMLSchema}string`.
 */
const derivedFromString = (): x.Type[] => [Currency, Status, USState, SKU];

/**
 * The type `{urn:example:order}Status`.
 */
export type Status = 'open' | 'shipped';
export const Status = x.named('Status', x.token({ enumeration: ['open', 'shipped'] }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}Tags`.
 */
export type Tags = string[];
export const Tags = x.named('Tags', x.list(x.ncName()), { namespace: 'urn:example:order' });

/**
 * The type `{urn:example:order}USState`.
 */
export type USState = 'AK' | 'AL' | 'CA';
export const USState = x.named('USState', x.string({ enumeration: ['AK', 'AL', 'CA'] }), {
    namespace: 'urn:example:order',
});

/**
 * An anonymous type in `{urn:example:order}Zip`, used in more than one place.
 */
export type ZipType = string;
export const ZipType = x.string({ pattern: '\\d{5}-\\d{4}' });

/**
 * The type `{urn:example:order}Zip`.
 */
export type Zip = number | ZipType;
export const Zip = x.named('Zip', x.union([x.int(), ZipType]), { namespace: 'urn:example:order' });

/**
 * The type `{urn:example:order}Address`.
 */
export interface Address {
    attributes: { country: string };
    children: { name: string; street: string[]; city: string; state: USState; zip: Zip };
}
export const Address: x.ComplexOf<'Address', Address> = x.complex({
    name: 'Address',
    namespace: 'urn:example:order',
    attributes: [x.attribute('country', x.nmtoken(), { fixed: 'US' })],
    content: x.sequence([
        x.element('name', x.string(), { namespace: 'urn:example:order', types: derivedFromString }),
        x.element('street', x.string(), {
            namespace: 'urn:example:order',
            maxOccurs: 'unbounded',
            types: derivedFromString,
        }),
        x.element('city', x.string(), { namespace: 'urn:example:order', types: derivedFromString }),
        x.element('state', USState, { namespace: 'urn:example:order' }),
        x.element('zip', Zip, {
            namespace: 'urn:example:order',
            types: (): x.Type[] => [ShortZip],
        }),
    ]),
});

/**
 * The type `{urn:example:order}SKU`.
 */
export type SKU = string;
export const SKU = x.named('SKU', x.string({ pattern: '\\d{3}-[A-Z]{2}' }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}Currency`.
 */
export type Currency = 'USD' | 'EUR';
export const Currency = x.named('Currency', x.string({ enumeration: ['USD', 'EUR'] }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}Amount`.
 */
export type Amount = string;
export const Amount = x.named('Amount', x.decimal({ fractionDigits: 2, minInclusive: '0' }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}Price`.
 */
export interface Price {
    attributes: { currency: Currency };
    text: Amount;
}
export const Price: x.ComplexOf<'Price', Price> = x.complex({
    name: 'Price',
    namespace: 'urn:example:order',
    attributes: [x.attribute('currency', Currency, { use: 'required' })],
    text: Amount,
});

/**
 * The type `{urn:example:order}Items`.
 */
export interface Items {
    attributes: x.NoProperties;
    children: {
        item?: {
            attributes: { partNum: SKU };
            children: { productName: string; quantity: number; price: Price; shipDate?: string };
        }[];
    };
}
export const Items: x.ComplexOf<'Items', Items> = x.complex({
    name: 'Items',
    namespace: 'urn:example:order',
    content: x.sequence([
        x.element(
            'item',
            x.complex({
                attributes: [x.attribute('partNum', SKU, { use: 'required' })],
                content: x.sequence([
                    x.element('productName', x.string(), {
                        namespace: 'urn:example:order',
                        types: derivedFromString,
                    }),
                    x.element('quantity', x.positiveInteger({ maxExclusive: 100 }), {
                        namespace: 'urn:example:order',
                    }),
                    x.element('price', Price, { namespace: 'urn:example:order' }),
                    x.element('shipDate', x.date(), {
                        namespace: 'urn:example:order',
                        minOccurs: 0,
                    }),
                ]),
            }),
            { namespace: 'urn:example:order', minOccurs: 0, maxOccurs: 'unbounded' }
        ),
    ]),
});

/**
 * The type `{urn:example:order}Note`.
 */
export interface Note {
    attributes: x.NoProperties;
    children: ({ name: '#text'; value: string } | { name: 'em'; value: string })[];
}
export const Note: x.ComplexOf<'Note', Note> = x.complex({
    name: 'Note',
    namespace: 'urn:example:order',
    content: x.sequence([
        x.element('em', x.string(), {
            namespace: 'urn:example:order',
            minOccurs: 0,
            maxOccurs: 'unbounded',
            types: derivedFromString,
        }),
    ]),
    mixed: true,
});

/**
 * The type `{urn:example:order}PurchaseOrderType`.
 */
export interface PurchaseOrderType {
    attributes: {
        orderDate: string;
        status: Status;
        version: string;
        tags?: Tags;
        '#any'?: x.XmlAttribute[];
    };
    children:
        | {
              shipTo: Address;
              billTo?: Address;
              comment?: string | null;
              giftWrap: boolean;
              plain?: never;
              items: Items;
              note?: Note[];
              '#any'?: x.XmlNode[];
          }
        | {
              shipTo: Address;
              billTo?: Address;
              comment?: string | null;
              giftWrap?: never;
              plain: { attributes: x.NoProperties };
              items: Items;
              note?: Note[];
              '#any'?: x.XmlNode[];
          };
}
export const PurchaseOrderType: x.ComplexOf<'PurchaseOrderType', PurchaseOrderType> = x.complex({
    name: 'PurchaseOrderType',
    namespace: 'urn:example:order',
    attributes: [
        x.attribute('orderDate', x.date(), { use: 'required' }),
        x.attribute('status', Status, { default: 'open' }),
        x.attribute('version', x.token(), { fixed: '1.0' }),
        x.attribute('tags', Tags),
        x.anyAttribute({ notNamespace: ['urn:example:order', null], processContents: 'skip' }),
    ],
    content: x.sequence([
        x.element('shipTo', Address, { namespace: 'urn:example:order' }),
        x.element('billTo', Address, { namespace: 'urn:example:order', minOccurs: 0 }),
        x.element('comment', x.string(), {
            namespace: 'urn:example:order',
            nillable: true,
            minOccurs: 0,
            types: derivedFromString,
        }),
        x.choice([
            x.element('giftWrap', x.boolean(), { namespace: 'urn:example:order' }),
            x.element('plain', x.complex(), { namespace: 'urn:example:order' }),
        ]),
        x.element('items', Items, { namespace: 'urn:example:order' }),
        x.element('note', Note, { namespace: 'urn:example:order', minOccurs: 0, maxOccurs: 2 }),
        x.any({
            notNamespace: ['urn:example:order', null],
            processContents: 'skip',
            minOccurs: 0,
            maxOccurs: 'unbounded',
        }),
    ]),
});

/**
 * The type `{urn:example:order}Holiday`.
 */
export type Holiday = string;
export const Holiday = x.named(
    'Holiday',
    x.gMonthDay({ minInclusive: '--01-01', enumeration: ['--01-01', '--12-25'] }),
    { namespace: 'urn:example:order' }
);

/**
 * The type `{urn:example:order}TagPair`.
 */
export type TagPair = string[];
export const TagPair = x.named('TagPair', x.list(x.ncName(), { enumeration: ['new sale'] }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}FewTags`.
 */
export type FewTags = string[];
export const FewTags = x.named('FewTags', x.list(x.ncName(), { maxLength: 3 }), {
    namespace: 'urn:example:order',
});

/**
 * The type `{urn:example:order}ShortZip`.
 */
export type ShortZip = number | ZipType;
export const ShortZip = x.named('ShortZip', x.union([x.int(), ZipType], { pattern: '\\d{5}' }), {
    namespace: 'urn:example:order',
});

/**
 * The element `{urn:example:order}purchaseOrder`.
 */
export type PurchaseOrder = PurchaseOrderType;
export const purchaseOrder: x.ElementSchema<'purchaseOrder', PurchaseOrder> = x.element(
    'purchaseOrder',
    PurchaseOrderType,
    { namespace: 'urn:example:order' }
);

/**
 * The element `{urn:example:order}comment`.
 */
export type Comment = string | null;
export const comment: x.ElementSchema<'comment', Comment> = x.element('comment', x.string(), {
    namespace: 'urn:example:order',
    nillable: true,
    types: derivedFromString,
});
