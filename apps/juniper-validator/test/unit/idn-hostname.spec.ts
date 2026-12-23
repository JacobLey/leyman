import { expect } from '@leyman/expect';
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';
import { suite, test } from 'mocha-chain';
import { stringCases } from '#test/helpers/json-schema-test-suite.js';

const testSuiteCases = await stringCases('idn-hostname');

/**
 * Examples of each contextual rule in RFC 5892 appendix A: names it allows, then names it rejects.
 */
const contextualRules: readonly [
    rule: string,
    valid: readonly string[],
    invalid: readonly string[],
][] = [
    [
        'A.1 ZERO WIDTH NON-JOINER',
        [
            // After a virama
            'क\u{94D}\u{200C}ष',
            // Between dual-joining letters, also with transparent marks around it
            'ب\u{200C}ب',
            'ب\u{64E}\u{200C}\u{64E}ب',
            // A left-joining letter before, a right-joining one after
            'ꡲ\u{200C}ꡀ',
            'ب\u{200C}ا',
        ],
        [
            'a\u{200C}b',
            // Nothing before or after
            '\u{200C}क',
            'क\u{200C}',
            'ب\u{200C}',
            // A right-joining letter before
            'ا\u{200C}ب',
            // A non-joining character after
            'ب\u{200C}١',
            'ꡀ\u{200C}ꡲ',
        ],
    ],
    ['A.2 ZERO WIDTH JOINER', ['क\u{94D}\u{200D}ष'], ['क\u{200D}ष', '\u{200D}क']],
    ['A.3 MIDDLE DOT', ['l·l', 'L·L'], ['l·', '·l', 'a·l', 'l·a']],
    ['A.4 GREEK LOWER NUMERAL SIGN (KERAIA)', ['α͵β'], ['α͵a', 'α͵']],
    // After an Arabic letter, the name still meets the Bidi rule
    ['A.5 HEBREW PUNCTUATION GERESH', ['א׳ב'], ['׳ב', 'ب׳']],
    ['A.6 HEBREW PUNCTUATION GERSHAYIM', ['א״ב'], ['״ב']],
    ['A.7 KATAKANA MIDDLE DOT', ['ぁ・', 'ァ・ァ', '丈・'], ['a・b', '・']],
    ['A.8 ARABIC-INDIC DIGITS', ['ب٠١'], ['ب٠۱']],
    ['A.9 EXTENDED ARABIC-INDIC DIGITS', ['۰۱', 'a۰'], ['۰٠']],
];

/**
 * Names that hold, or break, one of RFC 5893's Bidi rule's conditions, and nothing else.
 */
const bidiNames: readonly [description: string, name: string, valid: boolean][] = [
    ['A right-to-left label may end in nonspacing marks', 'א\u{300}', true],
    ['A right-to-left label may end in a digit', 'א1', true],
    ['A left-to-right label in a Bidi domain name', 'a1.א', true],
    ['A right-to-left label with a left-to-right letter', 'אa', false],
    ['A right-to-left label ending in a neutral', 'אʹ', false],
    ['A left-to-right label ending in a neutral, in a Bidi domain name', 'aʹ.א', false],
    ['A left-to-right label ending in a neutral, alone', 'aʹ', true],
    ['A right-to-left label with a hyphen and a neutral inside', 'ب-ʹب', true],
    ['A right-to-left label with a left-to-right letter inside', 'بaب', false],
    ['A left-to-right label ending in a letter, in a Bidi domain name', 'a.ب', true],
    [
        'A left-to-right label with a hyphen, a neutral, a joiner and a mark, in a Bidi domain name',
        'q\u{301}-ʹक\u{94D}\u{200D}ष.ب',
        true,
    ],
    ['A left-to-right label with a right-to-left letter inside', 'aبa', false],
];

/**
 * Names as UTS #46 maps them before the IDNA2008 checks.
 */
const mappedNames: readonly [description: string, name: string, valid: boolean][] = [
    ['Uppercase letters are lowercased', 'BÜCHER.EXAMPLE', true],
    ['A soft hyphen is removed', 'ex\u{AD}ample.com', true],
    ['A label of only ignored characters is empty', '\u{AD}.com', false],
    ['Deviation characters are kept', 'faß.de', true],
    ['UTS #46 allows symbols IDNA2008 disallows', '☃.com', false],
    ['A mapping to a disallowed character', '¨.com', false],
];

/**
 * A-labels, and labels that look like them.
 */
const aLabels: readonly [description: string, name: string, valid: boolean][] = [
    ['An A-label', 'xn--bcher-kva.example', true],
    ['An A-label and the U-label it encodes', 'xn--bcher-kva.bücher', true],
    ['An empty A-label', 'xn--.example', false],
    ['An A-label that decodes to a string not in NFC', 'xn--a-xbb', false],
    ['An A-label that decodes to a disallowed character', 'xn--ls8h', false],
    ['An A-label whose Punycode starts with its delimiter', 'xn---ls8h', false],
    ['An A-label with a character Punycode never writes', 'xn--bcher_kva', false],
    ['An R-LDH label that isn’t an A-label', 'ab--cd.example', false],
];

/**
 * Names at, and past, DNS's length limits, which count A-labels.
 */
const lengths: readonly [description: string, name: string, valid: boolean][] = [
    ['A U-label whose A-label is 63 octets', 'ü'.repeat(57), true],
    ['A U-label whose A-label is 64 octets', 'ü'.repeat(58), false],
    // Long enough to overflow Punycode's integers, were it encoded
    ['A U-label of thousands of characters', '𠀀'.repeat(5000), false],
    ['A U-label of thousands of ASCII characters and one other', `${'a'.repeat(3000)}ü`, false],
    ['A U-label too long for Punycode to encode', `${'a'.repeat(3000)}\u{10FFFD}`, false],
    // Decoding takes longer than the test may, by the square of the length
    ['An A-label of hundreds of thousands of characters', `xn--${'b'.repeat(300_000)}`, false],
    [
        'A name of 253 octets',
        ['a'.repeat(63), 'a'.repeat(63), 'a'.repeat(63), 'a'.repeat(61)].join('.'),
        true,
    ],
];

suite('idn-hostname format', () => {
    const idnHostname = makeValidator(stringSchema().format('idn-hostname'), {
        formats: idnFormats,
    });

    suite('JSON Schema Test Suite', () => {
        for (const { description, data, valid } of testSuiteCases) {
            test(description, () => {
                expect(idnHostname.is(data)).to.equal(valid);
            });
        }
    });

    suite('Contextual rules', () => {
        for (const [rule, valid, invalid] of contextualRules) {
            test(`${rule} allows its context`, () => {
                for (const name of valid) {
                    expect(idnHostname.is(name), name).to.equal(true);
                }
            });

            test(`${rule} rejects any other`, () => {
                for (const name of invalid) {
                    expect(idnHostname.is(name), name).to.equal(false);
                }
            });
        }
    });

    for (const [title, cases] of [
        ['Bidi rule', bidiNames],
        ['Mapping', mappedNames],
        ['A-labels', aLabels],
        ['Lengths', lengths],
    ] as const) {
        suite(title, () => {
            for (const [description, name, valid] of cases) {
                test(description, () => {
                    expect(idnHostname.is(name)).to.equal(valid);
                });
            }
        });
    }

    test('A lone surrogate is invalid', () => {
        expect(idnHostname.is('a\u{D800}b')).to.equal(false);
    });
});
