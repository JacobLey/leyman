import type { Packument } from '#internal/lib/release-age.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    installableLatest,
    readReleaseAge,
    releaseAgeExclusions,
} from '#internal/lib/release-age.js';

suite('release-age', () => {
    suite('readReleaseAge', () => {
        test("Is pnpm's default when unset", () => {
            expect(readReleaseAge({})).to.deep.equal({
                minutes: 1440,
                isDefault: true,
                exclude: [],
            });
        });

        test('Reads a null minimumReleaseAgeExclude as unset', () => {
            expect(
                readReleaseAge({ minimumReleaseAge: 0, minimumReleaseAgeExclude: null })
            ).to.deep.equal({ minutes: 0, isDefault: false, exclude: [] });
        });

        test('Rejects a minimumReleaseAgeExclude with an entry that is not a string', () => {
            expect(readReleaseAge({ minimumReleaseAgeExclude: ['a', 1] })).to.have.property(
                'invalid'
            );
        });
    });

    suite('installableLatest', () => {
        // 2026-11-10T00:00:00Z
        const publishedBy = 1_794_268_800_000;
        const old = '2026-11-01T00:00:00Z';
        const recent = '2026-11-15T00:00:00Z';

        const packument = (
            latest: string | undefined,
            times: Readonly<Record<string, string>>
        ): Packument => ({
            'dist-tags': latest === undefined ? {} : { latest },
            versions: Object.fromEntries(Object.keys(times).map(version => [version, {}])),
            time: times,
        });

        test('Is latest when nothing is held back', () => {
            expect(
                installableLatest(packument('2.0.0', { '2.0.0': recent }), undefined, [])
            ).to.deep.equal({ version: '2.0.0', reason: 'latest' });
        });

        test('Is latest, exempt, when minimumReleaseAgeExclude names the package', () => {
            expect(
                installableLatest(packument('2.0.0', { '2.0.0': recent }), publishedBy, true)
            ).to.deep.equal({ version: '2.0.0', reason: 'exempt' });
        });

        test('Is latest, undated, when the packument has no publish times', () => {
            expect(
                installableLatest(
                    { 'dist-tags': { latest: '2.0.0' }, versions: { '2.0.0': {} } },
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '2.0.0', reason: 'undated' });
        });

        test('Is latest when it is old enough', () => {
            expect(
                installableLatest(packument('2.0.0', { '1.0.0': old, '2.0.0': old }), publishedBy, [
                    '2.0.0',
                ])
            ).to.deep.equal({ version: '2.0.0', reason: 'aged' });
        });

        test('Counts a version published at the cutoff as old enough', () => {
            expect(
                installableLatest(
                    packument('2.0.0', { '2.0.0': '2026-11-10T00:00:00Z' }),
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '2.0.0', reason: 'aged' });
        });

        test('Is latest, exempt, when minimumReleaseAgeExclude names it', () => {
            expect(
                installableLatest(
                    packument('2.0.0', { '1.0.0': old, '2.0.0': recent }),
                    publishedBy,
                    ['2.0.0']
                )
            ).to.deep.equal({ version: '2.0.0', reason: 'exempt' });
        });

        test('Is undefined for a package with no latest', () => {
            expect(installableLatest({}, publishedBy, [])).to.equal(undefined);
            expect(
                installableLatest(packument(undefined, { '1.0.0': old }), undefined, [])
            ).to.equal(undefined);
        });

        test('Is undefined while no version is old enough', () => {
            expect(
                installableLatest(packument('1.0.0', { '1.0.0': recent }), publishedBy, [])
            ).to.equal(undefined);
        });

        test('Is undefined with publish times but no versions', () => {
            expect(
                installableLatest(
                    { 'dist-tags': { latest: '1.0.0' }, time: { '1.0.0': old } },
                    publishedBy,
                    []
                )
            ).to.equal(undefined);
        });

        test("Is undefined when latest isn't semver", () => {
            expect(
                installableLatest(packument('next', { '1.0.0': old }), publishedBy, [])
            ).to.equal(undefined);
        });

        test('Prefers the newest release of the same major', () => {
            expect(
                installableLatest(
                    packument('2.1.0', {
                        '1.9.0': old,
                        '2.0.0-rc.1': old,
                        '2.0.0': old,
                        '2.0.1': old,
                        '2.1.0': recent,
                    }),
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '2.0.1', reason: 'aged' });
        });

        test('Counts a version minimumReleaseAgeExclude names as a stand-in', () => {
            expect(
                installableLatest(
                    packument('2.1.0', { '2.0.1': old, '2.0.2': recent, '2.1.0': recent }),
                    publishedBy,
                    ['2.0.2']
                )
            ).to.deep.equal({ version: '2.0.2', reason: 'exempt' });
        });

        test('Prefers a prerelease of the same major to a lower major', () => {
            expect(
                installableLatest(
                    packument('2.0.0', {
                        '1.9.0': old,
                        '2.0.0-rc.0': old,
                        '2.0.0-rc.1': old,
                        '2.0.0': recent,
                    }),
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '2.0.0-rc.1', reason: 'aged' });
        });

        test('Falls back to a lower major', () => {
            expect(
                installableLatest(
                    packument('2.0.0', { '1.8.0': old, '1.9.0': old, '2.0.0': recent }),
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '1.9.0', reason: 'aged' });
        });

        test('Skips versions newer than latest, not semver, or without a publish time', () => {
            const found = packument('2.0.0', {
                '1.0.0': old,
                '3.0.0': old,
                next: old,
                '2.0.0': recent,
            });
            expect(
                installableLatest(
                    { ...found, versions: { ...found.versions, '1.5.0': {} } },
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '1.0.0', reason: 'aged' });
        });

        test('Skips prereleases of a lower major, and releases when latest is a prerelease', () => {
            expect(
                installableLatest(
                    packument('3.1.0-rc.2', {
                        '2.0.0-rc.0': old,
                        '2.9.0': old,
                        '3.0.0': old,
                        '3.1.0-rc.1': old,
                        '3.1.0-rc.2': recent,
                    }),
                    publishedBy,
                    []
                )
            ).to.deep.equal({ version: '3.1.0-rc.1', reason: 'aged' });
        });

        test('Skips a prerelease of a lower major when latest is a release', () => {
            expect(
                installableLatest(
                    packument('3.0.0', { '2.0.0-rc.0': old, '3.0.0': recent }),
                    publishedBy,
                    []
                )
            ).to.equal(undefined);
        });
    });

    suite('releaseAgeExclusions', () => {
        test('Exempts every version of a package it names', () => {
            expect(releaseAgeExclusions(['other', 'mocha-chain'], 'mocha-chain')).to.equal(true);
        });

        test('Exempts nothing of a package it leaves out', () => {
            expect(releaseAgeExclusions(['other'], 'mocha-chain')).to.deep.equal([]);
        });

        test('Matches * against any characters', () => {
            expect(releaseAgeExclusions(['@leyman/*'], '@leyman/configs')).to.equal(true);
        });

        test('Matches ? against one character', () => {
            expect(releaseAgeExclusions(['nx-lifecycl?'], 'nx-lifecycle')).to.equal(true);
        });

        test('Matches other characters literally', () => {
            expect(releaseAgeExclusions(['nx.lifecycle'], 'nx-lifecycle')).to.deep.equal([]);
        });

        test('Matches every name but the one after !', () => {
            expect(releaseAgeExclusions(['!mocha-chain'], 'nx-lifecycle')).to.equal(true);
            expect(releaseAgeExclusions(['!mocha-chain'], 'mocha-chain')).to.deep.equal([]);
        });

        test('Exempts the exact versions entries name', () => {
            expect(
                releaseAgeExclusions(
                    ['@leyman/configs@0.2.0 || 0.2.1', '@leyman/configs@0.3.0', 'other@1.0.0'],
                    '@leyman/configs'
                )
            ).to.deep.equal(['0.2.0', '0.2.1', '0.3.0']);
        });
    });
});
