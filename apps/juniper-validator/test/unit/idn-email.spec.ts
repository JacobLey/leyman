import { expect } from '@leyman/expect';
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';
import { suite, test } from 'mocha-chain';
import { stringCases } from '#test/helpers/json-schema-test-suite.js';

const testSuiteCases = await stringCases('idn-email');

const validAddresses = [
    'user@example.com',
    "!#$%&'*+-/=?^_`{|}~@example.com",
    'first.last@example.com',
    'δοκιμή@παράδειγμα.δοκιμή',
    '用户@例子。广告',
    '"a b"@example.com',
    '"a\\"b"@example.com',
    '"@"@example.com',
    '""@example.com',
    'user@[127.0.0.1]',
    // RFC 5321's Snum allows leading zeros
    'user@[001.02.3.004]',
    'user@[IPv6:2001:db8::1]',
    'user@[ipv6:::1]',
    'user@[IPv6:1:2:3:4:5:6:7:8]',
    'user@[IPv6:1:2:3:4:5:6::]',
    'user@[IPv6:::ffff:192.0.2.1]',
    'user@[IPv6:1:2:3:4:5:6:192.0.2.1]',
    'user@[IPv6:1:2::3:4:192.0.2.1]',
];

const invalidAddresses = [
    // The domain must have at least two labels, as `email` requires
    'user@localhost',
    'user@-example.com',
    'user@xn--ls8h.com',
    'a..b@example.com',
    '.a@example.com',
    'a.@example.com',
    'a b@example.com',
    '"a"b"@example.com',
    '"a\u{7}"@example.com',
    '"a\\é"@example.com',
    'a\u{D800}@example.com',
    'user@[256.0.0.1]',
    'user@[127.0.0.1',
    'user@[IPv6:1:2:3:4:5:6:7]',
    // `::` stands for at least two groups
    'user@[IPv6:1:2:3:4:5:6:7::]',
    'user@[IPv6:1:2:3:4:5:6::7]',
    'user@[IPv6:::1:2:3:4:5:6:7]',
    'user@[IPv6:1:2:3:4:5::192.0.2.1]',
    // IANA registers no other tag
    'user@[IPv7:1]',
    'user@[example.com]',
];

suite('idn-email format', () => {
    const idnEmail = makeValidator(stringSchema().format('idn-email'), { formats: idnFormats });

    suite('JSON Schema Test Suite', () => {
        for (const { description, data, valid } of testSuiteCases) {
            test(description, () => {
                expect(idnEmail.is(data)).to.equal(valid);
            });
        }
    });

    test('Valid addresses', () => {
        for (const address of validAddresses) {
            expect(idnEmail.is(address), address).to.equal(true);
        }
    });

    test('Invalid addresses', () => {
        for (const address of invalidAddresses) {
            expect(idnEmail.is(address), address).to.equal(false);
        }
    });
});
