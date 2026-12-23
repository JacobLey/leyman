import type { Context } from 'mocha';
import { fileURLToPath } from 'node:url';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { runFixture, sortedTitles } from '#test/helpers/run-fixture.js';

suite('Tests and hooks Mocha gives up on', () => {
    test('Leave the files their worker loads next as they are', async function (this: Context) {
        this.timeout(10_000);

        // Two workers, both busy with a file that leaves something unsettled, so the third file follows one of them
        const { passes, failures } = await runFixture(
            'after-abandoned',
            '--parallel',
            '--jobs',
            '2',
            '--timeout',
            '100',
            fileURLToPath(import.meta.resolve('#test/data/hanging.js')),
            fileURLToPath(import.meta.resolve('#test/data/thrown-later.js'))
        );

        expect(sortedTitles(passes)).to.deep.equal([
            'Next file passes',
            'Next file rejects a test declared inside it',
            'Thrown later until retried',
        ]);
        expect(sortedTitles(failures)).to.deep.equal([
            'Hanging async test',
            'Hanging done test',
            'Hanging Hook "before all" hook for "skipped"',
            'Thrown later every time',
        ]);
    });
});
