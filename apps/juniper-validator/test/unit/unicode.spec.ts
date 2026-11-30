import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    bidiClass,
    combiningMark,
    derivedProperty,
    joiningType,
    mapCodePoints,
    script,
} from '#internal/unicode.js';

/**
 * Each lookup, with characters and the values Unicode gives them. All are assigned in Unicode 6 or earlier, so their
 * values are stable across the versions a runtime may have.
 */
const lookups = [
    [
        'derivedProperty',
        derivedProperty,
        [
            ['\0', 'DISALLOWED'],
            ['a', 'PVALID'],
            ['-', 'PVALID'],
            // Uppercase letters, spaces and symbols are DISALLOWED
            ['A', 'DISALLOWED'],
            [' ', 'DISALLOWED'],
            ['☃', 'DISALLOWED'],
            ['\u{200C}', 'CONTEXTJ'],
            ['\u{200D}', 'CONTEXTJ'],
            ['·', 'CONTEXTO'],
            ['・', 'CONTEXTO'],
            ['٩', 'CONTEXTO'],
            // Exceptions (RFC 5892 section 2.6)
            ['ß', 'PVALID'],
            ['ـ', 'DISALLOWED'],
            // Unstable, ignorable, and in an ignorable block
            ['ª', 'DISALLOWED'],
            ['\u{AD}', 'DISALLOWED'],
            ['\u{20D0}', 'DISALLOWED'],
            // Old Hangul jamo
            ['ᄀ', 'DISALLOWED'],
            ['\u{378}', 'UNASSIGNED'],
            // A noncharacter is DISALLOWED, not UNASSIGNED
            ['\u{10FFFF}', 'DISALLOWED'],
        ],
    ],
    [
        'bidiClass',
        bidiClass,
        [
            ['a', 'L'],
            ['0', 'EN'],
            ['-', 'ES'],
            ['א', 'R'],
            ['ب', 'AL'],
            ['٠', 'AN'],
            ['\u{300}', 'NSM'],
            ['\u{200C}', 'BN'],
            ['·', 'ON'],
        ],
    ],
    [
        'joiningType',
        joiningType,
        [
            ['ب', 'D'],
            ['ꡲ', 'L'],
            ['ا', 'R'],
            ['\u{64E}', 'T'],
            ['a', 'U'],
            ['\u{200C}', 'U'],
        ],
    ],
    [
        'combiningMark',
        combiningMark,
        [
            ['a', 'None'],
            ['\u{300}', 'Mark'],
            ['\u{903}', 'Mark'],
            ['\u{94D}', 'Virama'],
        ],
    ],
    [
        'script',
        script,
        [
            ['α', 'Greek'],
            ['א', 'Hebrew'],
            ['ぁ', 'Japanese'],
            ['ァ', 'Japanese'],
            ['丈', 'Japanese'],
            ['a', 'Other'],
            ['・', 'Other'],
        ],
    ],
] as const;

/**
 * Characters and UTS #46's mapping of them.
 */
const mappings = [
    // Before the first mapped code point
    ['\0', '\0'],
    ['a', 'a'],
    ['A', 'a'],
    ['Ａ', 'a'],
    ['𝐀', 'a'],
    ['。', '.'],
    // Ignored
    ['\u{AD}', ''],
    ['\u{E01EF}', ''],
    // Mapped to several code points
    ['㎒', 'mhz'],
    ['¨', ' \u{308}'],
    // Case pairs: the uppercase letter is mapped, the lowercase one kept
    ['Ā', 'ā'],
    ['ā', 'ā'],
    // Deviations are kept, as are valid and disallowed code points
    ['ß', 'ß'],
    ['\u{200C}', '\u{200C}'],
    ['☃', '☃'],
    ['\u{80}', '\u{80}'],
    // After the last mapped code point
    ['\u{10FFFF}', '\u{10FFFF}'],
] as const;

suite('Unicode tables', () => {
    for (const [name, lookup, expected] of lookups) {
        test(`${name} finds each character's value`, () => {
            for (const [char, value] of expected) {
                expect((lookup as (char: string) => string)(char), char).to.equal(value);
            }
        });
    }

    test('mapCodePoints maps each character as UTS #46 does', () => {
        for (const [char, mapped] of mappings) {
            expect(mapCodePoints(char), char).to.equal(mapped);
        }
    });

    test('mapCodePoints maps a string character by character', () => {
        expect(mapCodePoints('ＢÜcher\u{AD}。ＥＸＡＭＰＬＥ')).to.equal('bücher.example');
    });
});
