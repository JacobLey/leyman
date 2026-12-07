import type { Context } from 'mocha';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { runFixture, sortedTitles } from '#test/helpers/run-fixture.js';

suite('Hooks chained from a hook that fails', () => {
    test('Do not run, and report only the original failure', async function (this: Context) {
        this.timeout(10_000);

        const { passes, failures } = await runFixture('failed-hook');

        expect(sortedTitles(passes)).to.deep.equal(['Check ran']);
        expect(
            failures
                .map(({ fullTitle, err }) => [fullTitle, err.message])
                .toSorted(([a], [b]) => a!.localeCompare(b!))
        ).to.deep.equal([
            ['before fails "before all" hook: b for "skipped"', '<before failed>'],
            [
                'before of a parent suite fails "before all" hook: parent in "before of a parent suite fails"',
                '<parent before failed>',
            ],
            ['beforeEach fails "before each" hook: b for "skipped"', '<beforeEach failed>'],
        ]);
    });
});
