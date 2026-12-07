/* eslint-disable sonarjs/no-clear-text-protocols, unicorn/prefer-https -- IRIs from the RFC and the JSON Schema Test Suite, which only match their text */
import { expect } from '@leyman/expect';
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';

/**
 * Valid in both formats: absolute IRIs.
 * From RFC 3987 (sections 3.1, 3.2 and 6.4) and JSON Schema Test Suite's `format-iri.json`.
 */
const iris = [
    'http://résumé.example.org',
    'http://www.example.org/Dürst',
    'http://www.example.org/D%C3%BCrst',
    'http://xn--99zt52a.example.org/%e2%80%ae',
    'http://ƒøø.ßår/?∂éœ=πîx#πîüx',
    'http://ƒøø.com/blah_(wîkïpédiå)_blah#ßité-1',
    'http://ƒøø.ßår/?q=Test%20URL-encoded%20stuff',
    "http://-.~_!$&'()*+,;=:%40:80%2f::::::@example.com",
    'http://[2001:0db8:85a3:0000:0000:8a2e:0370:7334]',
    'http://[2001:db8::1]',
    // Each form of an IPv6 address with `::`, by how many groups precede it
    'http://[::1:2:3:4:5:6:7]',
    'http://[1::2:3:4:5:6:7]',
    'http://[1:2::3:4:5:6:7]',
    'http://[1:2:3::4:5:6:7]',
    'http://[1:2:3:4::5:6:7]',
    'http://[1:2:3:4:5::6:7]',
    'http://[1:2:3:4:5:6:7::]',
    'http://[::ffff:192.168.0.1]',
    'http://[v1.fe]/',
    'http://192.168.0.1/p',
    'urn:example:resource',
    'file:/etc/hosts',
    'mailto:',
    'http://ƒøø.ßår/𐌀',
    // A character of each range of planes 4 to 14 in `ucschar`
    'http://example.org/\u{40000}\u{5FFFD}\u{60000}',
    'http://example.org/\u{70000}\u{8FFFD}\u{90000}',
    'http://example.org/\u{A0000}\u{BFFFD}\u{C0000}',
    'http://example.org/\u{D0000}\u{EFFFD}',
    'http://ƒøø.ßår/?q=\u{F0000}',
];

/**
 * Valid only as `iri-reference`: relative references.
 */
const relativeReferences = [
    '//ƒøø.ßår/?∂éœ=πîx#πîüx',
    '/âππ',
    'âππ',
    '#ƒrägmênt',
    '//[2001:db8::1]/p',
    '/âππ/𐌀',
    '?q=\u{F0000}',
    './â:b',
    '',
];

/**
 * Invalid in both formats.
 */
const invalids = [
    String.raw`\\WINDOWS\filëßåré`,
    String.raw`#ƒräg\mênt`,
    'http://2001:0db8:85a3:0000:0000:8a2e:0370:7334',
    'http://[::ffff:192.168.0.01]',
    '//[::ffff:192.168.0.01]/p',
    'http://ƒøø.ßår/\n',
    '/âππ\n',
    'http://ƒøø.ßår/%6G',
    'http://ƒøø.ßår/%A',
    'http://ƒøø.ßår/%',
    '/%',
    'http://ƒøø.ßår:abc/path',
    '//ƒøø.ßår:abc/p',
    'http://â@b@ƒøø.ßår/',
    '//â@b@ƒøø.ßår/',
    'http://ƒøø.ßår/[::1]',
    'http://example.org/a b',
    // Private use characters are only allowed in the query
    'http://example.org/\u{E000}',
    // Noncharacters are not `ucschar`
    'http://example.org/\u{FFFE}',
    'http://example.org/<>',
];

/**
 * Invalid as an `iri`, though valid as an `iri-reference`, or invalid as both but only for the scheme.
 */
const invalidSchemes = ['htτp://example.com', '1http://example.com', 'ht_tp://example.com'];

suite('IRI formats', () => {
    const iri = makeValidator(stringSchema().format('iri'));
    const iriReference = makeValidator(stringSchema().format('iri-reference'));

    test('Absolute IRIs are both', () => {
        for (const value of iris) {
            expect(iri.is(value), value).to.equal(true);
            expect(iriReference.is(value), value).to.equal(true);
        }
    });

    test('Relative references are only IRI references', () => {
        for (const value of relativeReferences) {
            expect(iri.is(value), value).to.equal(false);
            expect(iriReference.is(value), value).to.equal(true);
        }
    });

    test('Invalid strings are neither', () => {
        for (const value of invalids) {
            expect(iri.is(value), value).to.equal(false);
            expect(iriReference.is(value), value).to.equal(false);
        }
    });

    test('A scheme is ASCII and starts with a letter', () => {
        for (const value of invalidSchemes) {
            expect(iri.is(value), value).to.equal(false);
        }
        // A colon in a relative reference's first segment would read as a scheme
        expect(iriReference.is('â:b')).to.equal(false);
        expect(iriReference.is('1http://example.com')).to.equal(false);
    });
});
