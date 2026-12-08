import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { isOlder, parseVersion } from '#internal/lib/semver.js';

suite('semver', () => {
    suite('parseVersion', () => {
        test('Splits a version into its parts', () => {
            expect(parseVersion('10.20.30-rc.1+build.5')).to.deep.equal({
                release: [10, 20, 30],
                prerelease: ['rc', '1'],
            });
        });

        test('Is undefined for anything around a version', () => {
            expect(parseVersion('v1.2.3')).to.equal(undefined);
            expect(parseVersion('1.2.3x')).to.equal(undefined);
        });
    });

    suite('isOlder', () => {
        const ordered: readonly (readonly [older: string, newer: string, why: string])[] = [
            ['0.9.0', '0.10.0', 'Orders each part as a number'],
            ['1.9.9', '2.0.0', 'Orders by major first'],
            ['1.0.0-beta', '1.0.0', 'Puts a prerelease before its release'],
            ['1.0.0-beta.2', '1.0.0-beta.10', 'Orders numeric identifiers as numbers'],
            ['1.0.0-9', '1.0.0-alpha', 'Puts numeric identifiers before words'],
            ['1.0.0-alpha', '1.0.0-beta', 'Orders words by ASCII'],
            ['1.0.0-beta', '1.0.0-beta.1', 'Puts fewer identifiers first'],
            ['1.0.0-alpha.2', '1.0.0-beta.1', 'Orders by the first identifier that differs'],
            ['1.0.0-10', '1.0.0-0a', 'Puts numbers of several digits before words'],
            ['1.0.0-2', '1.0.0-a1', 'Counts an identifier ending in digits as a word'],
            ['1.0.0-0', '1.0.0-1a', 'Counts an identifier starting with digits as a word'],
        ];
        for (const [older, newer, why] of ordered) {
            test(`${why}: ${older} < ${newer}`, () => {
                expect(isOlder(older, newer)).to.equal(true);
                expect(isOlder(newer, older)).to.equal(false);
            });
        }

        test('Ignores build metadata', () => {
            expect(isOlder('1.0.0-beta+a', '1.0.0-beta+b')).to.equal(false);
        });

        test("Never counts a version that isn't semver as older", () => {
            expect(isOlder('local', '1.0.0')).to.equal(false);
            expect(isOlder('1.0.0', 'v2')).to.equal(false);
        });
    });
});
