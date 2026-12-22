import { createRequire } from 'node:module';
import { domainToASCII, domainToUnicode } from 'node:url';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import * as Punycode from 'punycode-esm';

// Checks punycode-esm against punycode.js (the version it ports), Node.js's legacy `punycode` module and Node.js's
// UTS 46 processing (`node:url`), on generated input. Fixed seeds keep every run the same.

/**
 * The parts of punycode.js's API these tests call. punycode.js ships no types.
 */
interface PunycodeJs {
    decode: (input: string) => string;
    encode: (input: string) => string;
    toASCII: (input: string) => string;
    toUnicode: (input: string) => string;
    ucs2: {
        decode: (input: string) => number[];
        encode: (codePoints: readonly number[]) => string;
    };
}

// Not `punycode`: Node.js resolves that name to its own (deprecated) copy, an older version. Required, as punycode.js
// ships no types
const reference = createRequire(import.meta.url)('punycode.js') as PunycodeJs;
/**
 * Node.js's copy of punycode.js: 2.1.0, with the fixes since to decoding. Deprecated, so its warning is silenced
 * while it loads.
 */
const legacy = ((): Pick<PunycodeJs, 'decode' | 'encode'> => {
    const wasSilenced = process.noDeprecation ?? false;
    process.noDeprecation = true;
    try {
        // eslint-disable-next-line n/no-deprecated-api, n/no-unsupported-features/node-builtins -- The deprecated module is what these tests compare against. Mocha needs Node.js 20.19 or later, which has `getBuiltinModule`
        return process.getBuiltinModule('node:punycode');
    } finally {
        process.noDeprecation = wasSilenced;
    }
})();

const options = { numRuns: 2000, seed: 20_261_129 };

const lowercase = { num: 26, build: (index: number) => String.fromCodePoint(0x61 + index) };
const uppercase = { num: 26, build: (index: number) => String.fromCodePoint(0x41 + index) };
const decimal = { num: 10, build: (index: number) => String.fromCodePoint(0x30 + index) };
const hyphen = { num: 1, build: () => '-' };

/**
 * Pieces of domain names, weighted towards what Punycode and IDNA treat specially.
 */
const piece = fc.oneof(
    { weight: 4, arbitrary: fc.mapToConstant(lowercase, uppercase, decimal, hyphen) },
    {
        weight: 2,
        arbitrary: fc.constantFrom(
            // Full stops
            '.',
            '\u{3002}',
            '\u{FF0E}',
            '\u{FF61}',
            '@',
            // Deviation characters and joiners
            '\u{DF}',
            '\u{3C2}',
            '\u{200C}',
            '\u{200D}',
            // A combining mark and a soft hyphen
            '\u{301}',
            '\u{AD}',
            'xn--',
            'XN--',
            'Xn--'
        ),
    },
    {
        weight: 2,
        arbitrary: fc.integer({ min: 0x80, max: 0x7ff }).map(c => String.fromCodePoint(c)),
    },
    // Includes lone surrogates
    {
        weight: 2,
        arbitrary: fc.integer({ min: 0x800, max: 0xffff }).map(c => String.fromCodePoint(c)),
    },
    {
        weight: 1,
        arbitrary: fc.integer({ min: 0x10000, max: 0x10ffff }).map(c => String.fromCodePoint(c)),
    },
    // Without U+007F DEL, which toASCII encodes and punycode.js leaves alone
    { weight: 1, arbitrary: fc.integer({ min: 0, max: 0x7e }).map(c => String.fromCodePoint(c)) }
);
const text = fc.array(piece, { maxLength: 30 }).map(pieces => pieces.join(''));
/**
 * Mostly Punycode digits, with a few characters that aren't.
 */
const punycodeText = fc
    .array(
        fc.oneof(
            { weight: 20, arbitrary: fc.mapToConstant(lowercase, decimal, hyphen) },
            { weight: 1, arbitrary: fc.constantFrom('A', 'Z', '!', '~', '\u{80}') }
        ),
        { maxLength: 25 }
    )
    .map(chars => chars.join(''));

/**
 * What a call returns, or the class of error it throws.
 *
 * Only the class: where several labels are invalid, punycode.js reports the last one (it maps labels from the end),
 * and punycode-esm the first.
 *
 * @param fn - call to make
 * @returns its result, or the error's class
 */
const outcome = (fn: () => unknown): unknown => {
    try {
        return { value: fn() };
    } catch (error) {
        return { error: (error as Error).constructor };
    }
};

/**
 * Converts a label with punycode.js.
 *
 * @param label - label of a domain
 * @param method - which conversion
 * @returns converted label
 */
const referenceLabel = (label: string, method: 'toASCII' | 'toUnicode'): string => {
    if (method === 'toASCII') {
        return /\P{ASCII}/v.test(label) ? `xn--${reference.encode(label)}` : label;
    }
    return label.startsWith('xn--')
        ? reference.decode(label.slice('xn--'.length).toLowerCase())
        : label;
};

/**
 * Converts each label of a domain with punycode.js, the way punycode-esm splits an email address: the local part ends
 * at the first `@`, and the domain is the rest, `@` and all.
 *
 * @param domain - domain name or email address
 * @param method - which conversion
 * @returns converted domain
 */
const referenceByLabel = (domain: string, method: 'toASCII' | 'toUnicode'): string => {
    const domainStart = domain.indexOf('@') + 1;
    const labels = domain.slice(domainStart).split(/[.\u{3002}\u{FF0E}\u{FF61}]/v);
    return (
        domain.slice(0, domainStart) + labels.map(label => referenceLabel(label, method)).join('.')
    );
};

suite('Oracle', () => {
    suite('punycode.js', () => {
        test('encode, decode and ucs2', () => {
            fc.assert(
                fc.property(text, punycodeText, (input, encoded) => {
                    expect(outcome(() => Punycode.encode(input))).to.deep.equal(
                        outcome(() => reference.encode(input))
                    );
                    for (const decodable of [input, encoded]) {
                        expect(outcome(() => Punycode.decode(decodable))).to.deep.equal(
                            outcome(() => reference.decode(decodable))
                        );
                    }
                    const codePoints = Punycode.ucs2Decode(input);
                    expect(codePoints).to.deep.equal(reference.ucs2.decode(input));
                    expect(Punycode.ucs2Encode(codePoints)).to.equal(input);
                }),
                options
            );
        });

        test('toASCII and toUnicode', () => {
            fc.assert(
                fc.property(text, punycodeText, (input, encoded) => {
                    for (const domain of [input, `xn--${encoded}`, `${encoded}.xn--${encoded}`]) {
                        for (const method of ['toASCII', 'toUnicode'] as const) {
                            const isEmail = (domain.match(/@/gv) ?? []).length > 1;
                            const expected = outcome(() =>
                                isEmail
                                    ? referenceByLabel(domain, method)
                                    : reference[method](domain)
                            );
                            expect(outcome(() => Punycode[method](domain))).to.deep.equal(expected);
                        }
                    }
                }),
                options
            );
        });

        test('Email addresses with several @s keep everything after the first', () => {
            fc.assert(
                fc.property(text, text, text, (local, first, second) => {
                    const email = `${local.replaceAll('@', '')}@${first}@${second}`;
                    for (const method of ['toASCII', 'toUnicode'] as const) {
                        expect(outcome(() => Punycode[method](email))).to.deep.equal(
                            outcome(() => referenceByLabel(email, method))
                        );
                    }
                }),
                options
            );
        });

        test('Reports the first of several invalid labels', () => {
            // Where punycode.js reports `Invalid input`, for the last label
            expect(() => Punycode.toUnicode('xn--\u{80}-.xn--\u{200D}')).to.throw(
                RangeError,
                'Illegal input >= 0x80 (not a basic code point)'
            );
        });
    });

    suite('Node.js punycode', () => {
        test('encode and decode', () => {
            fc.assert(
                fc.property(text, punycodeText, (input, encoded) => {
                    const ascii = Punycode.encode(input);
                    expect(ascii).to.equal(legacy.encode(input));
                    for (const decodable of [ascii, encoded, input]) {
                        expect(outcome(() => Punycode.decode(decodable))).to.deep.equal(
                            outcome(() => legacy.decode(decodable))
                        );
                    }
                    // Round trip, by code point (a lone high surrogate before a low one pairs up)
                    expect(Punycode.ucs2Decode(Punycode.decode(ascii))).to.deep.equal(
                        Punycode.ucs2Decode(input)
                    );
                }),
                options
            );
        });
    });

    suite('node:url (UTS 46)', () => {
        test('Converts a domain in its canonical form the same way', () => {
            fc.assert(
                fc.property(text, punycodeText, (input, encoded) => {
                    for (const domain of [input, `xn--${encoded}`, `${input}.${encoded}`]) {
                        const ascii = domainToASCII(domain);
                        const unicode = domainToUnicode(ascii);
                        // Not a valid domain, or one with a label UTS 46 leaves encoded, as what it decodes to is
                        // invalid. Or an `xn---` label, see below. Or not canonical, as converting it back gives
                        // another domain: Node.js 22.12 decodes `xn--a-` to `a`, which converts to `a`
                        if (
                            ascii === '' ||
                            ascii.split('.').some(label => label.startsWith('xn---')) ||
                            unicode.split('.').some(label => label.startsWith('xn--')) ||
                            domainToASCII(unicode) !== ascii
                        ) {
                            continue;
                        }
                        expect(Punycode.toASCII(unicode)).to.equal(ascii);
                        expect(Punycode.toUnicode(ascii)).to.equal(unicode);
                    }
                }),
                options
            );
        });

        test('Rejects a label whose Punycode starts with the delimiter', () => {
            // With no basic code points before it, the delimiter is a digit, and `-` is not one: RFC 3492 section
            // 6.2 (https://www.rfc-editor.org/rfc/rfc3492#section-6.2). Node.js's URL parser (Ada) decodes it anyway
            expect(domainToUnicode('xn---ls8h')).to.equal('\u{1F4A9}');
            expect(() => Punycode.toUnicode('xn---ls8h')).to.throw(RangeError, 'Invalid input');
            expect(Punycode.toASCII('\u{1F4A9}')).to.equal('xn--ls8h');
        });
    });
});
