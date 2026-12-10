import type { x as X } from 'xenever';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, x, XeneverInvalidSchemaError, XeneverValidationError } from 'xenever';

/**
 * Reads a text as a simple type, as the content of an element.
 *
 * @param type - schema value of the type
 * @param text - the element's text
 * @returns its value
 */
const read = (type: X.SimpleType, text: string): unknown =>
    parse(`<v>${text}</v>`, x.element('v', type));

/**
 * Asserts a text is invalid for the type.
 *
 * @param type - schema value of the type
 * @param text - text as written
 * @param reason - matches the message
 */
const expectInvalid = (type: X.SimpleType, text: string, reason: RegExp): void => {
    expect(() => read(type, text)).to.throw(XeneverValidationError, reason);
};

/**
 * Asserts a type is an invalid schema value.
 *
 * @param type - schema value of the type
 * @param reason - matches the message
 * @param path - path to the invalid construct
 */
const expectInvalidSchema = (type: unknown, reason: RegExp, path: string): void => {
    expect(() => read(type as X.SimpleType, ''))
        .to.throw(XeneverInvalidSchemaError, reason)
        .that.includes({ path });
};

suite('Facets', () => {
    suite('Lengths', () => {
        test('Counts characters of strings, by code point', () => {
            expect(read(x.string({ length: 2 }), '😀a')).to.equal('😀a');
            expectInvalid(
                x.string({ length: 2 }),
                'abc',
                /"abc" has length 3, expected exactly 2/v
            );
            expectInvalid(x.string({ minLength: 2 }), 'a', /expected at least 2/v);
            expectInvalid(
                x.string({ minLength: 1, maxLength: 2 }),
                'abc',
                /expected between 1 and 2/v
            );
            expectInvalid(x.string({ maxLength: 2 }), 'abc', /expected between 0 and 2/v);
        });

        test('Counts length after whitespace processing', () => {
            expect(read(x.token({ maxLength: 1 }), '  a  ')).to.equal('a');
        });

        test('Counts octets of binary types', () => {
            expect(read(x.hexBinary({ length: 2 }), '0aff')).to.equal('0aff');
            expect(read(x.base64Binary({ length: 2 }), 'aGk=')).to.equal('aGk=');
            expect(read(x.base64Binary({ length: 1 }), 'aA==')).to.equal('aA==');
            expectInvalid(x.base64Binary({ maxLength: 2 }), 'aGVsbG8h', /has length 6/v);
        });

        test('Passes every QName, as XSD 1.0 deprecates them there', () => {
            expect(read(x.qname({ length: 1 }), 'abc')).to.deep.equal({
                namespace: null,
                localName: 'abc',
            });
            expect(read(x.qname({ minLength: 5, maxLength: 9 }), 'a')).to.deep.equal({
                namespace: null,
                localName: 'a',
            });
            expectInvalidSchema(
                x.qname({ length: 1, maxLength: 2 }),
                /`length` can't be combined with `minLength` or `maxLength`/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.qname({ minLength: 2, maxLength: 1 }),
                /`minLength` is greater than `maxLength`/v,
                '/type/facets'
            );
        });

        test('Counts items of lists', () => {
            expect(read(x.list(x.int(), { minLength: 2 }), '1 2')).to.deep.equal([1, 2]);
            expectInvalid(x.list(x.int(), { minLength: 2 }), '1', /"1" has length 1/v);
        });
    });

    suite('Patterns', () => {
        test('Matches the whole value after whitespace processing', () => {
            expect(read(x.token({ pattern: '[a-z]+' }), ' abc ')).to.equal('abc');
            expectInvalid(
                x.token({ pattern: '[a-z]+' }),
                'abc1',
                /"abc1" does not match the pattern "\[a-z\]\+"/v
            );
        });

        test('Needs every pattern of an array to match', () => {
            const type = x.string({ pattern: ['[a-z]+', '.{3}'] });
            expect(read(type, 'abc')).to.equal('abc');
            expectInvalid(type, 'ab', /does not match the pattern "\.\{3\}"/v);
        });

        test('Checks the lexical form of numbers', () => {
            expect(read(x.int({ pattern: '0\\d' }), '07')).to.equal(7);
            expectInvalid(x.int({ pattern: '0\\d' }), '7', /does not match/v);
        });

        test('Applies to every family of types', () => {
            for (const [type, match, miss] of [
                [x.float({ pattern: '1\\.0' }), '1.0', '1'],
                [x.boolean({ pattern: 'true' }), 'true', '1'],
                [x.date({ pattern: '.*Z' }), '2026-01-01Z', '2026-01-01'],
                [x.hexBinary({ pattern: '[a-f]*' }), 'ab', 'AB'],
                [x.base64Binary({ pattern: '[A-Z]*' }), 'AAAA', 'aaaa'],
                [x.qname({ pattern: 'a' }), 'a', 'b'],
            ] as const) {
                expect(() => read(type, match), type.kind).not.to.throw();
                expectInvalid(type, miss, /does not match the pattern/v);
            }
        });

        test('Checks lists and unions as written', () => {
            expectInvalid(x.list(x.int(), { pattern: '\\d' }), '1 2', /"1 2" does not match/v);
            expect(read(x.union([x.int()], { pattern: '\\d' }), ' 1 ')).to.equal(1);
            expectInvalid(x.union([x.int()], { pattern: '\\d' }), '12', /does not match/v);
        });
    });

    suite('Ranges', () => {
        test('Compares integers', () => {
            const type = x.int({ minInclusive: 1, maxExclusive: '10' });
            expect(read(type, '1')).to.equal(1);
            expectInvalid(type, '0', /"0" is outside `minInclusive` 1/v);
            expectInvalid(type, '10', /"10" is outside `maxExclusive` 10/v);
        });

        test('Compares decimals exactly', () => {
            const type = x.decimal({
                minExclusive: '0.1',
                maxInclusive: '100000000000000000000.5',
            });
            expect(read(type, '0.10000000000000000001')).to.equal('0.10000000000000000001');
            expect(read(type, '100000000000000000000.5')).to.equal('100000000000000000000.5');
            expectInvalid(type, '0.1', /outside `minExclusive` 0\.1/v);
            expectInvalid(type, '100000000000000000000.50001', /outside `maxInclusive`/v);
            expectInvalid(type, '-1', /outside `minExclusive`/v);
            expectInvalid(type, '1000000000000000000000', /outside `maxInclusive`/v);
        });

        test('Compares negative decimals', () => {
            const type = x.decimal({ minInclusive: -2.5, maxInclusive: '-1' });
            expect(read(type, '-2.5')).to.equal('-2.5');
            expectInvalid(type, '-2.51', /outside `minInclusive` -2\.5/v);
            expectInvalid(type, '-10', /outside `minInclusive`/v);
            expectInvalid(type, '-0.5', /outside `maxInclusive`/v);
            expectInvalid(type, '1', /outside `maxInclusive`/v);
        });

        test('Compares bigints', () => {
            const type = x.integer({ bigint: true, minInclusive: '9223372036854775808' });
            expect(read(type, '9223372036854775808')).to.equal(9_223_372_036_854_775_808n);
            expectInvalid(type, '9223372036854775807', /outside `minInclusive`/v);
        });

        test('Compares floats, NaN in no range', () => {
            const type = x.double({ minInclusive: 0, maxInclusive: 1 });
            expect(read(type, '0.5')).to.equal(0.5);
            expectInvalid(type, '2', /outside `maxInclusive` 1/v);
            expectInvalid(type, 'NaN', /outside `minInclusive` 0/v);
        });
    });

    suite('Dates', () => {
        test('Compares dateTimes on the timeline', () => {
            const type = x.dateTime({
                minInclusive: '2026-01-01T00:00:00Z',
                maxExclusive: '2026-02-01T00:00:00.5-01:30',
            });
            expect(read(type, ' 2026-01-01T01:00:00+01:00 ')).to.equal('2026-01-01T01:00:00+01:00');
            expect(read(type, '2026-02-01T01:30:00.4999Z')).to.equal('2026-02-01T01:30:00.4999Z');
            expectInvalid(
                type,
                '2026-01-01T00:59:59.9+01:00',
                /"2026-01-01T00:59:59\.9\+01:00" is outside `minInclusive` "2026-01-01T00:00:00Z"/v
            );
            expectInvalid(type, '2026-02-01T01:30:00.5Z', /outside `maxExclusive`/v);
            expectInvalid(type, '-2026-01-15T00:00:00Z', /outside `minInclusive`/v);
        });

        test('Compares values without a timezone with each other', () => {
            const type = x.date({ minExclusive: '-0001-12-31', maxInclusive: '0001-03-01' });
            expect(read(type, '0001-01-01')).to.equal('0001-01-01');
            expectInvalid(type, '-0001-12-31', /outside `minExclusive`/v);
            expectInvalid(type, '0001-03-02', /outside `maxInclusive`/v);
        });

        test('Places a value without a timezone 14 hours either side of one with', () => {
            const type = x.dateTime({ minInclusive: '2026-01-02T00:00:00Z' });
            expect(read(type, '2026-01-02T14:00:01')).to.equal('2026-01-02T14:00:01');
            expectInvalid(type, '2026-01-01T09:59:59', /outside `minInclusive`/v);
            // Indeterminate: it may be either side of the bound.
            expectInvalid(type, '2026-01-02T14:00:00', /outside `minInclusive`/v);
            expectInvalid(type, '2026-01-01T10:00:00', /outside `minInclusive`/v);
            const local = x.dateTime({ maxInclusive: '2026-01-02T00:00:00' });
            expect(read(local, '2026-01-01T09:59:59Z')).to.equal('2026-01-01T09:59:59Z');
            expectInvalid(local, '2026-01-01T10:00:00Z', /outside `maxInclusive`/v);
            expectInvalid(local, '2026-01-02T14:00:01Z', /outside `maxInclusive`/v);
            const localMin = x.dateTime({ minInclusive: '2026-01-02T00:00:00' });
            expect(read(localMin, '2026-01-02T14:00:01Z')).to.equal('2026-01-02T14:00:01Z');
            expectInvalid(localMin, '2026-01-02T14:00:00Z', /outside `minInclusive`/v);
            expectInvalid(localMin, '2026-01-01T10:00:00Z', /outside `minInclusive`/v);
        });

        test('Counts the days of each month and year, BCE included', () => {
            // The same instant either side of a day boundary, so every day between is counted.
            for (const [before, after] of [
                ['2023-02-28T23:00:00-02:00', '2023-03-01T01:00:00Z'],
                ['2024-02-29T23:00:00-02:00', '2024-03-01T01:00:00Z'],
                ['2100-02-28T23:00:00-02:00', '2100-03-01T01:00:00Z'],
                ['2000-02-29T23:00:00-02:00', '2000-03-01T01:00:00Z'],
                ['2023-03-31T23:00:00-02:00', '2023-04-01T01:00:00Z'],
                ['2023-04-30T23:00:00-02:00', '2023-05-01T01:00:00Z'],
                ['1999-12-31T23:00:00-02:00', '2000-01-01T01:00:00Z'],
                ['-0001-12-31T23:00:00-02:00', '0000-01-01T01:00:00Z'],
                ['-0400-02-29T23:00:00-02:00', '-0400-03-01T01:00:00Z'],
                ['-0401-02-28T23:00:00-02:00', '-0401-03-01T01:00:00Z'],
                ['2023-01-01T24:00:00Z', '2023-01-02T00:00:00Z'],
            ] as const) {
                expect(read(x.dateTime({ enumeration: [after] }), before)).to.equal(before);
            }
        });

        test('Orders the values of each type by every field', () => {
            for (const [type, lower, higher] of [
                [x.date({ minExclusive: '2026-01-05' }), '2026-01-05', '2026-02-05'],
                [x.time({ minExclusive: '22:00:00' }), '22:00:00', '23:00:00'],
                [x.gYear({ minExclusive: '2025' }), '2025', '2026'],
                [x.gYearMonth({ minExclusive: '2023-11' }), '2023-11', '2023-12'],
                [x.gMonth({ minExclusive: '--11' }), '--11', '--12'],
            ] as const) {
                expect(read(type, higher), higher).to.equal(higher);
                expectInvalid(type, lower, /outside `minExclusive`/v);
            }
        });

        test('Accepts equal inclusive bounds', () => {
            const type = x.date({ minInclusive: '2026-01-01', maxInclusive: '2026-01-01' });
            expect(read(type, '2026-01-01')).to.equal('2026-01-01');
        });

        test('Fills the fields a type lacks', () => {
            expect(read(x.time({ maxInclusive: '00:00:00' }), '24:00:00')).to.equal('24:00:00');
            expectInvalid(x.time({ maxExclusive: '23:00:00' }), '23:00:00.0', /outside/v);
            expect(read(x.gYear({ minInclusive: '2026' }), '2026')).to.equal('2026');
            expectInvalid(x.gYearMonth({ maxInclusive: '2026-02' }), '2026-03', /outside/v);
            expectInvalid(x.gMonthDay({ minInclusive: '--02-29' }), '--02-28', /outside/v);
            expectInvalid(x.gDay({ maxInclusive: '---30' }), '---31', /outside/v);
            expect(read(x.gMonth({ enumeration: ['--02'] }), '--02')).to.equal('--02');
        });

        test('Matches an enumeration by value, returning the text as written', () => {
            const type = x.date({ enumeration: ['2026-11-12Z', '2026-11-13'] });
            expect(read(type, '2026-11-12+00:00')).to.equal('2026-11-12+00:00');
            expect(read(type, '2026-11-13')).to.equal('2026-11-13');
            expectInvalid(
                type,
                '2026-11-13Z',
                /"2026-11-13Z" is not one of the enumerated values/v
            );
            expect(
                read(x.dateTime({ enumeration: ['2026-11-12T24:00:00Z'] }), '2026-11-13T00:00:00Z')
            ).to.equal('2026-11-13T00:00:00Z');
        });

        test('Compares durations by the four dateTimes', () => {
            const type = x.duration({ minInclusive: 'P1M', maxInclusive: 'P1Y' });
            expect(read(type, 'P12M')).to.equal('P12M');
            expect(read(type, 'P32D')).to.equal('P32D');
            expect(read(type, 'PT744H0.5S')).to.equal('PT744H0.5S');
            // Shorter than some months and longer than others.
            expectInvalid(type, 'P30D', /"P30D" is outside `minInclusive` "P1M"/v);
            expectInvalid(type, 'P365DT0.000001S', /outside `maxInclusive`/v);
            expectInvalid(type, '-P1M', /outside `minInclusive`/v);
            // Longer than February, and shorter than the other months.
            expectInvalid(x.duration({ minExclusive: 'P29D' }), 'P1M', /outside `minExclusive`/v);
            // Months that end in January or February count from the year before.
            expect(read(x.duration({ maxExclusive: 'P1Y' }), 'P4M')).to.equal('P4M');
            expect(read(x.duration({ enumeration: ['P1Y', '-PT1M'] }), '-PT60S')).to.equal(
                '-PT60S'
            );
            expect(read(x.duration({ enumeration: ['PT1.50S'] }), 'PT1.5S')).to.equal('PT1.5S');
        });

        test('Orders durations the order finds equal without equating them', () => {
            // `P11M` reaches the instants `P10M31D` does from all four dateTimes, but is another value.
            const type = x.duration({ minInclusive: 'P10M31D', maxInclusive: 'P11M' });
            expect(read(type, 'P11M')).to.equal('P11M');
            expect(read(type, 'P10M31D')).to.equal('P10M31D');
            expectInvalid(type, 'P10M30D', /outside `minInclusive`/v);
            expectInvalid(
                x.duration({ enumeration: ['P11M'] }),
                'P10M31D',
                /not one of the enumerated values/v
            );
        });

        test('Rejects facet values that are not valid for the type', () => {
            expectInvalidSchema(
                x.date({ minInclusive: 1 } as never),
                /Expected a string/v,
                '/type/facets/minInclusive'
            );
            expectInvalidSchema(
                x.date({ enumeration: ['2026-11-12', '2026-13-01'] }),
                /"2026-13-01" is not a valid date/v,
                '/type/facets/enumeration/1'
            );
        });

        test('Rejects a lower bound above the upper bound, but not one it can not compare', () => {
            expectInvalidSchema(
                x.duration({ minInclusive: 'P2D', maxInclusive: 'P1D' }),
                /`minInclusive` "P2D" must be at most `maxInclusive` "P1D"/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.date({ minExclusive: '2026-01-01', maxInclusive: '2026-01-01' }),
                /`minExclusive` "2026-01-01" must be less than `maxInclusive` "2026-01-01"/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.time({ minInclusive: '01:00:00', minExclusive: '00:00:00' }),
                /`minInclusive` can't be combined/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.time({ maxInclusive: '01:00:00', maxExclusive: '02:00:00' }),
                /`maxInclusive` can't be combined/v,
                '/type/facets'
            );
            const type = x.duration({ minInclusive: 'P1M', maxInclusive: 'P30D' });
            expectInvalid(type, 'P30D', /outside `minInclusive`/v);
        });
    });

    suite('List enumerations', () => {
        test('Matches lists item by item, by value', () => {
            const type = x.list(x.int(), { enumeration: ['1 2', ' 3 '] });
            expect(read(type, ' 01  +2 ')).to.deep.equal([1, 2]);
            expect(read(type, '3')).to.deep.equal([3]);
            expectInvalid(type, '1', /"1" is not one of the enumerated values/v);
            expectInvalid(type, '2 1', /"2 1" is not one of the enumerated values/v);
            expect(
                read(x.list(x.date(), { enumeration: ['2026-11-12Z'] }), '2026-11-12+00:00')
            ).to.deep.equal(['2026-11-12+00:00']);
            expect(read(x.list(x.token(), { enumeration: [''] }), ' ')).to.deep.equal([]);
        });

        test('Rejects enumeration values that are not valid lists', () => {
            expectInvalidSchema(
                x.list(x.int(), { enumeration: [1] } as never),
                /Expected a string/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.list(x.int(), { enumeration: ['1 a'] }),
                /"a" is not a valid int/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.list(x.int(), { maxLength: 1, enumeration: ['1 2'] }),
                /has length 2/v,
                '/type/facets/enumeration/0'
            );
        });
    });

    suite('Enumerations by value', () => {
        test('Matches binary values by their octets', () => {
            const hex = x.hexBinary({ enumeration: ['0A1B'] });
            expect(read(hex, '0a1b')).to.equal('0a1b');
            expectInvalid(hex, '0A1C', /"0A1C" is not one of the enumerated values/v);
            const base64 = x.base64Binary({ enumeration: ['aGk='] });
            expect(read(base64, ' aG k= ')).to.equal('aG k=');
            expectInvalid(base64, 'aGo=', /is not one of the enumerated values/v);
        });

        test('Never matches a value of the other binary type', () => {
            // `aGk=` and `6869` are the same two octets, but hexBinary and base64Binary are separate types.
            const either = x.union([x.hexBinary(), x.base64Binary()], {
                enumeration: ['6869'],
            });
            expect(read(either, '6869')).to.equal('6869');
            expectInvalid(either, 'aGk=', /is not one of the enumerated values/v);
        });

        test('Matches QNames by namespace name and local name, whatever the prefixes', () => {
            const type = x.qname({
                enumeration: ['p:a', 'b'],
                namespaces: { p: 'urn:p', '': 'urn:d' },
            });
            const element = x.element('v', type);
            expect(parse('<v xmlns:q="urn:p">q:a</v>', element)).to.deep.equal({
                namespace: 'urn:p',
                localName: 'a',
            });
            expect(parse('<v xmlns:d="urn:d">d:b</v>', element)).to.deep.equal({
                namespace: 'urn:d',
                localName: 'b',
            });
            // `b` without a default namespace is in none, not `urn:d`.
            for (const document of ['<v xmlns:p="urn:other">p:a</v>', '<v>b</v>']) {
                expect(() => parse(document, element)).to.throw(
                    XeneverValidationError,
                    /is not one of the enumerated values/v
                );
            }
        });

        test('Matches lists of QNames item by item', () => {
            const type = x.list(x.qname(), {
                enumeration: ['p:a p:b'],
                namespaces: { p: 'urn:p' },
            });
            const element = x.element('v', type);
            expect(parse('<v xmlns:q="urn:p">q:a q:b</v>', element)).to.have.length(2);
            expect(() => parse('<v xmlns:q="urn:p">q:b q:a</v>', element)).to.throw(
                XeneverValidationError,
                /is not one of the enumerated values/v
            );
        });

        test('Matches a union value in the value space of the member reading it', () => {
            const type = x.union([x.int({ maxInclusive: 5 }), x.decimal(), x.float()], {
                enumeration: ['1.0', 'INF'],
            });
            // The int member reads `1`, the decimal member `1.0`: both are decimals.
            expect(read(type, '1')).to.equal(1);
            expect(read(type, 'INF')).to.equal(Number.POSITIVE_INFINITY);
            expectInvalid(type, '2', /"2" is not one of the enumerated values/v);
        });

        test('Never matches a union value of another primitive type', () => {
            // The int member reads `1`, the float member `1e0`: one number, but of different primitive types.
            const type = x.union([x.int(), x.float()], { enumeration: ['1'] });
            expect(read(type, '01')).to.equal(1);
            expectInvalid(type, '1e0', /"1e0" is not one of the enumerated values/v);
            const strings = x.union([x.string({ pattern: '[a-z]+' }), x.anyUri()], {
                enumeration: ['a'],
            });
            expect(read(strings, 'a')).to.equal('a');
            // `anyURI` is a primitive type of its own: its `a` is no string.
            expectInvalid(
                x.union([x.string({ pattern: '[0-9]+' }), x.anyUri()], { enumeration: ['1'] }),
                'a',
                /is not one of the enumerated values/v
            );
        });

        test('Resolves a QName union member against the namespaces of the enumeration', () => {
            const type = x.union([x.int(), x.qname()], {
                enumeration: ['1', 'p:a'],
                namespaces: { p: 'urn:p' },
            });
            const element = x.element('v', type);
            expect(parse('<v xmlns:q="urn:p">q:a</v>', element)).to.deep.equal({
                namespace: 'urn:p',
                localName: 'a',
            });
            expect(parse('<v>1</v>', element)).to.equal(1);
        });

        test('Matches lists of unions item by item', () => {
            const type = x.list(x.union([x.int(), x.token()]), { enumeration: ['1 a'] });
            expect(read(type, '01 a')).to.deep.equal([1, 'a']);
            expectInvalid(type, '1 b', /is not one of the enumerated values/v);
        });

        test('Rejects enumeration values that are not valid for the type', () => {
            expectInvalidSchema(
                x.hexBinary({ enumeration: ['0'] }),
                /hexBinary/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.hexBinary({ enumeration: [10] } as never),
                /Expected a string/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.qname({ enumeration: ['p:a'] }),
                /The prefix of QName "p:a" is not declared/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.union([x.int()], { enumeration: ['a'] }),
                /"a" is not valid for any member of the union/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.union([x.int()], { enumeration: [1] } as never),
                /Expected a string/v,
                '/type/facets/enumeration/0'
            );
        });

        test('Rejects invalid namespaces', () => {
            expectInvalidSchema(
                x.qname({ enumeration: ['a'], namespaces: { '1': 'urn:p' } }),
                /Expected an NCName prefix/v,
                '/type/facets/namespaces/1'
            );
            expectInvalidSchema(
                x.union([x.qname()], { namespaces: { p: '' } }),
                /Expected an NCName prefix/v,
                '/type/facets/namespaces/p'
            );
        });

        test('Rejects namespaces without an enumeration, whose prefixes they bind', () => {
            for (const type of [
                x.qname({ namespaces: { p: 'urn:p' } }),
                x.qname({ pattern: '.*', namespaces: {} }),
                x.list(x.qname(), { namespaces: { p: 'urn:p' } }),
                x.union([x.qname()], { namespaces: { p: 'urn:p' } }),
            ]) {
                expectInvalidSchema(
                    type,
                    /^`namespaces` binds the prefixes of `enumeration` values, so it needs an `enumeration`/v,
                    '/type/facets/namespaces'
                );
            }
        });
    });

    suite('Digits', () => {
        test('Counts total digits of the value', () => {
            const type = x.decimal({ totalDigits: 4 });
            expect(read(type, '0012.3400')).to.equal('12.34');
            expect(read(type, '0.0012')).to.equal('0.0012');
            expectInvalid(type, '0.00012', /has more than `totalDigits` 4/v);
            expectInvalid(type, '12345', /has more than `totalDigits` 4/v);
        });

        test('Counts fraction digits of the value', () => {
            const type = x.decimal({ fractionDigits: 1 });
            expect(read(type, '1.50')).to.equal('1.5');
            expectInvalid(type, '1.55', /has more than `fractionDigits` 1/v);
        });

        test('Applies to integers', () => {
            expectInvalid(x.long({ totalDigits: 2 }), '100', /`totalDigits` 2/v);
        });
    });

    suite('Enumerations', () => {
        test('Accepts only the values listed', () => {
            const type = x.token({ enumeration: ['a b', 'c'] });
            expect(read(type, ' a   b ')).to.equal('a b');
            expectInvalid(type, 'd', /"d" is not one of the enumerated values/v);
        });

        test('Compares numbers by value', () => {
            expect(read(x.int({ enumeration: [1, 2] }), '+01')).to.equal(1);
            expect(read(x.integer({ bigint: true, enumeration: ['-5'] }), '-05')).to.equal(-5n);
            expect(read(x.decimal({ enumeration: ['1.5'] }), '1.50')).to.equal('1.5');
            expect(read(x.double({ enumeration: [0, Number.NaN] }), '-0')).to.equal(-0);
            expect(Number.isNaN(read(x.double({ enumeration: [Number.NaN] }), 'NaN'))).to.equal(
                true
            );
            expect(read(x.double({ enumeration: [-0] }), '-0')).to.equal(-0);
            expect(read(x.double({ enumeration: [Number.POSITIVE_INFINITY] }), 'INF')).to.equal(
                Number.POSITIVE_INFINITY
            );
            expect(
                read(x.float({ enumeration: [0.5, Number.NEGATIVE_INFINITY] }), '-INF')
            ).to.equal(Number.NEGATIVE_INFINITY);
        });
    });

    suite('Whitespace', () => {
        test('Makes a string type stricter', () => {
            expect(read(x.string({ whiteSpace: 'collapse' }), ' a  b ')).to.equal('a b');
            expect(read(x.string({ whiteSpace: 'replace' }), '\ta')).to.equal(' a');
            expect(read(x.token({ whiteSpace: 'collapse' }), ' a ')).to.equal('a');
        });
    });

    suite('Invalid facets', () => {
        test('Rejects a facet that does not apply to the type', () => {
            expectInvalidSchema(
                x.boolean({ length: 1 } as never),
                /The facet `length` doesn't apply/v,
                '/type/facets/length'
            );
        });

        test('Rejects an unknown facet', () => {
            expectInvalidSchema(
                { kind: 'string', facets: { maxlength: 1 } },
                /Unknown property `maxlength`/v,
                '/type/facets'
            );
        });

        test('Rejects facets that are not an object', () => {
            expectInvalidSchema(
                { kind: 'string', facets: [] },
                /Expected an object/v,
                '/type/facets'
            );
        });

        test('Rejects `namespaces` on a type whose values are never QNames', () => {
            expectInvalidSchema(
                x.string({ namespaces: {} } as never),
                /The facet `namespaces` doesn't apply/v,
                '/type/facets/namespaces'
            );
        });

        test('Rejects lengths that are not non-negative integers', () => {
            expectInvalidSchema(
                x.string({ length: -1 }),
                /Expected an integer of at least 0/v,
                '/type/facets/length'
            );
            expectInvalidSchema(
                x.string({ minLength: 1.5 }),
                /Expected an integer/v,
                '/type/facets/minLength'
            );
            expectInvalidSchema(
                x.string({ maxLength: -1 }),
                /Expected an integer of at least 0/v,
                '/type/facets/maxLength'
            );
        });

        test('Rejects length with minLength or maxLength', () => {
            expectInvalidSchema(
                x.string({ length: 1, maxLength: 2 }),
                /`length` can't be combined/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.string({ length: 1, minLength: 0 }),
                /`length` can't be combined/v,
                '/type/facets'
            );
        });

        test('Rejects minLength above maxLength', () => {
            expectInvalidSchema(
                x.string({ minLength: 3, maxLength: 2 }),
                /`minLength` is greater than `maxLength`/v,
                '/type/facets'
            );
            expect(read(x.string({ minLength: 2, maxLength: 2 }), 'ab')).to.equal('ab');
        });

        test('Rejects both inclusive and exclusive bounds', () => {
            expectInvalidSchema(
                x.int({ minInclusive: 1, minExclusive: 0 }),
                /`minInclusive` can't be combined/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.int({ maxInclusive: 1, maxExclusive: 2 }),
                /`maxInclusive` can't be combined/v,
                '/type/facets'
            );
        });

        test('Rejects a lower bound above the upper bound', () => {
            expectInvalidSchema(
                x.int({ minInclusive: 3, maxInclusive: 2 }),
                /`minInclusive` 3 must be at most `maxInclusive` 2/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.decimal({ minExclusive: '1.5', maxExclusive: '1.25' }),
                /`minExclusive` 1\.5 must be at most `maxExclusive` 1\.25/v,
                '/type/facets'
            );
        });

        test('Rejects an exclusive bound equal to the other bound', () => {
            expectInvalidSchema(
                x.int({ minExclusive: 2, maxInclusive: 2 }),
                /`minExclusive` 2 must be less than `maxInclusive` 2/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.integer({ bigint: true, minInclusive: '5', maxExclusive: '5' }),
                /`minInclusive` 5 must be less than `maxExclusive` 5/v,
                '/type/facets'
            );
        });

        test('Rejects a bound out of order with the bounds of an integer type', () => {
            expectInvalidSchema(
                x.positiveInteger({ maxExclusive: 1 }),
                /`minInclusive` 1 \(of `positiveInteger`\) must be less than `maxExclusive` 1/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.unsignedByte({ minExclusive: 255 }),
                /`minExclusive` 255 must be less than `maxInclusive` 255 \(of `unsignedByte`\)/v,
                '/type/facets'
            );
            expect(
                parse('<a>1</a>', x.element('a', x.positiveInteger({ maxInclusive: 1 })))
            ).to.equal(1);
        });

        test('Rejects a NaN bound, which is not ordered', () => {
            expectInvalidSchema(
                x.double({ minInclusive: Number.NaN, maxInclusive: 1 }),
                /`minInclusive` NaN must be at most `maxInclusive` 1/v,
                '/type/facets'
            );
        });

        test('Accepts equal inclusive bounds, INF included', () => {
            expect(read(x.int({ minInclusive: 2, maxInclusive: 2 }), '2')).to.equal(2);
            // Allowed by XSD, though nothing is in range.
            expectInvalid(
                x.int({ minExclusive: 1, maxExclusive: 1 }),
                '1',
                /outside `minExclusive`/v
            );
            expect(
                read(
                    x.double({
                        minInclusive: Number.POSITIVE_INFINITY,
                        maxInclusive: Number.POSITIVE_INFINITY,
                    }),
                    'INF'
                )
            ).to.equal(Number.POSITIVE_INFINITY);
        });

        test('Rejects a bound outside the type', () => {
            expectInvalidSchema(
                x.byte({ maxInclusive: 1000 }),
                /"1000" is not a valid byte/v,
                '/type/facets/maxInclusive'
            );
            expectInvalidSchema(
                x.int({ minInclusive: 1.5 }),
                /"1\.5" is not a valid int/v,
                '/type/facets/minInclusive'
            );
        });

        test('Rejects a bound of the wrong type', () => {
            expectInvalidSchema(
                x.int({ minInclusive: true } as never),
                /Expected a number or string/v,
                '/type/facets/minInclusive'
            );
            expectInvalidSchema(
                x.double({ minInclusive: '1' } as never),
                /Expected a number \(at/v,
                '/type/facets/minInclusive'
            );
        });

        test('Rejects totalDigits below 1 and fractionDigits above it', () => {
            expectInvalidSchema(
                x.decimal({ totalDigits: 0 }),
                /at least 1/v,
                '/type/facets/totalDigits'
            );
            expectInvalidSchema(
                x.decimal({ totalDigits: 1, fractionDigits: 2 }),
                /`fractionDigits` is greater/v,
                '/type/facets'
            );
            expectInvalidSchema(
                x.decimal({ fractionDigits: -1 }),
                /Expected an integer of at least 0/v,
                '/type/facets/fractionDigits'
            );
            expect(read(x.decimal({ totalDigits: 2, fractionDigits: 2 }), '0.12')).to.equal('0.12');
        });

        test('Rejects a whiteSpace weaker than collapse on each string type that collapses', () => {
            for (const type of [
                x.language({ whiteSpace: 'replace' }),
                x.nmtoken({ whiteSpace: 'replace' }),
                x.name({ whiteSpace: 'replace' }),
                x.ncName({ whiteSpace: 'replace' }),
                x.id({ whiteSpace: 'replace' }),
                x.idref({ whiteSpace: 'replace' }),
                x.entity({ whiteSpace: 'replace' }),
                x.anyUri({ whiteSpace: 'replace' }),
            ]) {
                expectInvalidSchema(
                    type,
                    /`whiteSpace` must be one of `collapse` \(at/v,
                    '/type/facets/whiteSpace'
                );
            }
        });

        test('Rejects a whiteSpace weaker than the type', () => {
            expectInvalidSchema(
                x.token({ whiteSpace: 'preserve' }),
                /`whiteSpace` must be one of `collapse`/v,
                '/type/facets/whiteSpace'
            );
            expectInvalidSchema(
                x.normalizedString({ whiteSpace: 'preserve' }),
                /must be one of `replace`, `collapse`/v,
                '/type/facets/whiteSpace'
            );
            expectInvalidSchema(
                x.string({ whiteSpace: 'trim' } as never),
                /must be one of `preserve`, `replace`, `collapse`/v,
                '/type/facets/whiteSpace'
            );
        });

        test('Rejects an enumeration value not in the form parsing returns', () => {
            expectInvalidSchema(
                x.token({ enumeration: [' a'] }),
                /" a" is not in the form parsing returns \("a"\)/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.decimal({ enumeration: ['1.50'] }),
                /\("1\.5"\)/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.long({ bigint: true, enumeration: ['+5' as '5'] }),
                /\("5"\)/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                x.float({ enumeration: [0.1] }),
                /0\.1 is not in the form parsing returns \(0\.10000000149011612\)/v,
                '/type/facets/enumeration/0'
            );
        });

        test('Rejects an invalid enumeration value', () => {
            expectInvalidSchema(
                x.int({ enumeration: [1.5] }),
                /"1\.5" is not a valid int/v,
                '/type/facets/enumeration/0'
            );
            expectInvalidSchema(
                { kind: 'int', facets: { enumeration: 1 } },
                /Expected an array/v,
                '/type/facets/enumeration'
            );
        });

        test('Rejects a pattern that is not a string', () => {
            expectInvalidSchema(
                { kind: 'string', facets: { pattern: [1] } },
                /Expected a string/v,
                '/type/facets/pattern/0'
            );
            expectInvalidSchema(
                { kind: 'string', facets: { pattern: 1 } },
                /Expected an array/v,
                '/type/facets/pattern'
            );
        });

        test('Locates an invalid pattern', () => {
            expectInvalidSchema(x.string({ pattern: '[' }), /./v, '/type/facets/pattern');
            expectInvalidSchema(x.union([x.int()], { pattern: '[' }), /./v, '/type/facets/pattern');
        });

        test('Rejects bigint on a type that is always a number', () => {
            expectInvalidSchema(
                { kind: 'int', bigint: true },
                /Unknown property `bigint`/v,
                '/type'
            );
        });

        test('Rejects a bigint flag that is not a boolean', () => {
            expectInvalidSchema(
                { kind: 'integer', bigint: 1 },
                /Expected a boolean/v,
                '/type/bigint'
            );
        });
    });
});
