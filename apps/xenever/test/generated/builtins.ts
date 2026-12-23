import { x } from 'xenever';

/**
 * The type `Measure`.
 */
export interface Measure {
    attributes: { unit?: string };
    text: string;
}
export const Measure: x.ComplexOf<'Measure', Measure> = x.complex({
    name: 'Measure',
    attributes: [x.attribute('unit', x.token())],
    text: x.decimal(),
});

/**
 * The element `values`.
 */
export type Values = {
    attributes: {
        anyURI?: string;
        base64Binary?: string;
        boolean?: boolean;
        byte?: number;
        date?: string;
        dateTime?: string;
        decimal?: string;
        double?: number;
        duration?: string;
        ENTITY?: string;
        float?: number;
        gDay?: string;
        gMonth?: string;
        gMonthDay?: string;
        gYear?: string;
        gYearMonth?: string;
        hexBinary?: string;
        ID?: string;
        IDREF?: string;
        int?: number;
        integer?: number;
        language?: string;
        long?: number;
        Name?: string;
        NCName?: string;
        negativeInteger?: number;
        NMTOKEN?: string;
        nonNegativeInteger?: number;
        nonPositiveInteger?: number;
        normalizedString?: string;
        positiveInteger?: number;
        QName?: x.QNameValue;
        short?: number;
        string?: string;
        time?: string;
        token?: string;
        unsignedByte?: number;
        unsignedInt?: number;
        unsignedLong?: number;
        unsignedShort?: number;
        dateEnumerated?: string;
        dateTimeEnumerated?: string;
        durationEnumerated?: string;
        gDayEnumerated?: string;
        gMonthEnumerated?: string;
        gMonthDayEnumerated?: string;
        gYearEnumerated?: string;
        gYearMonthEnumerated?: string;
        timeEnumerated?: string;
        hexBinaryEnumerated?: string;
        QNameEnumerated?: x.QNameValue;
        unionEnumerated?: number | string;
        numbers?: number[];
        numberOrWord?: number | string;
        anonymousString?: string;
        anonymousInteger?: number;
    };
    children: { measure: Measure };
};
export const values: x.ElementSchema<'values', Values> = x.element(
    'values',
    x.complex({
        attributes: [
            x.attribute('anyURI', x.anyUri()),
            x.attribute('base64Binary', x.base64Binary()),
            x.attribute('boolean', x.boolean()),
            x.attribute('byte', x.byte()),
            x.attribute('date', x.date()),
            x.attribute('dateTime', x.dateTime()),
            x.attribute('decimal', x.decimal()),
            x.attribute('double', x.double()),
            x.attribute('duration', x.duration()),
            x.attribute('ENTITY', x.entity()),
            x.attribute('float', x.float()),
            x.attribute('gDay', x.gDay()),
            x.attribute('gMonth', x.gMonth()),
            x.attribute('gMonthDay', x.gMonthDay()),
            x.attribute('gYear', x.gYear()),
            x.attribute('gYearMonth', x.gYearMonth()),
            x.attribute('hexBinary', x.hexBinary()),
            x.attribute('ID', x.id()),
            x.attribute('IDREF', x.idref()),
            x.attribute('int', x.int()),
            x.attribute('integer', x.integer()),
            x.attribute('language', x.language()),
            x.attribute('long', x.long()),
            x.attribute('Name', x.name()),
            x.attribute('NCName', x.ncName()),
            x.attribute('negativeInteger', x.negativeInteger()),
            x.attribute('NMTOKEN', x.nmtoken()),
            x.attribute('nonNegativeInteger', x.nonNegativeInteger()),
            x.attribute('nonPositiveInteger', x.nonPositiveInteger()),
            x.attribute('normalizedString', x.normalizedString()),
            x.attribute('positiveInteger', x.positiveInteger()),
            x.attribute('QName', x.qname()),
            x.attribute('short', x.short()),
            x.attribute('string', x.string()),
            x.attribute('time', x.time()),
            x.attribute('token', x.token()),
            x.attribute('unsignedByte', x.unsignedByte()),
            x.attribute('unsignedInt', x.unsignedInt()),
            x.attribute('unsignedLong', x.unsignedLong()),
            x.attribute('unsignedShort', x.unsignedShort()),
            x.attribute('dateEnumerated', x.date({ enumeration: ['2026-01-01'] })),
            x.attribute('dateTimeEnumerated', x.dateTime({ enumeration: ['2026-01-01T00:00:00'] })),
            x.attribute('durationEnumerated', x.duration({ enumeration: ['P1D'] })),
            x.attribute('gDayEnumerated', x.gDay({ enumeration: ['---01'] })),
            x.attribute('gMonthEnumerated', x.gMonth({ enumeration: ['--01'] })),
            x.attribute('gMonthDayEnumerated', x.gMonthDay({ enumeration: ['--01-01'] })),
            x.attribute('gYearEnumerated', x.gYear({ enumeration: ['2026'] })),
            x.attribute('gYearMonthEnumerated', x.gYearMonth({ enumeration: ['2026-01'] })),
            x.attribute('timeEnumerated', x.time({ enumeration: ['00:00:00'] })),
            x.attribute('hexBinaryEnumerated', x.hexBinary({ enumeration: ['0A'] })),
            x.attribute(
                'QNameEnumerated',
                x.qname({ enumeration: ['p:a'], namespaces: { p: 'urn:p' } })
            ),
            x.attribute(
                'unionEnumerated',
                x.union([x.int(), x.token()], { enumeration: ['1', 'none'] })
            ),
            x.attribute('numbers', x.list(x.int())),
            x.attribute('numberOrWord', x.union([x.int(), x.token()])),
            x.attribute('anonymousString', x.string({})),
            x.attribute('anonymousInteger', x.integer({})),
        ],
        content: x.sequence([x.element('measure', Measure)]),
    })
);
