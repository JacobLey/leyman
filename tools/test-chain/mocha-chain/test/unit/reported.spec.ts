import type { Context } from 'mocha';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { runFixture, sortedTitles } from '#test/helpers/run-fixture.js';

suite('What Mocha reports', () => {
    test('Names a hook after its function, and lists tests still to be written', async function (this: Context) {
        this.timeout(10_000);

        const { passes, pending, failures } = await runFixture('reported');

        expect(passes).to.deep.equal([]);
        expect(sortedTitles(pending)).to.deep.equal([
            'Named hook Chained, still to be written',
            'Still to be written',
        ]);
        expect(sortedTitles(failures)).to.deep.equal([
            'Named hook "before each" hook: insertUser for "skipped"',
        ]);
    });
});
