import type { Context } from 'mocha';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { runFixture, sortedTitles } from '#test/helpers/run-fixture.js';

suite('Handle used outside the suite of its hook', () => {
    test('Fails with HookOrderError', async function (this: Context) {
        this.timeout(10_000);

        const { passes, failures } = await runFixture('out-of-scope');

        // Failures would list the parent's `after` of "Nested after" if it didn't receive the nested suite's context
        expect(sortedTitles(passes)).to.deep.equal([
            'Nested after inner inner runs',
            'Nested suite inner inner sees n',
            'Sibling suites A A sees port',
        ]);
        expect(sortedTitles(failures)).to.deep.equal([
            'Nested suite parent uses nested handle',
            'Sibling suites B B reuses handle from A',
        ]);
        const [parent, sibling] = failures.toSorted((a, b) =>
            a.fullTitle.localeCompare(b.fullTitle)
        );
        expect(parent!.err.message).to.match(
            /^beforeEach hook "nested" has not run for this test, so its context can't reach this hook or test\./v
        );
        expect(sibling!.err.message).to.match(
            /^before hook "make server" belongs to a suite that has finished/v
        );
    });

    test('Fails rather than waits when the suite of its hook does not run', async function (this: Context) {
        this.timeout(10_000);

        const { passes, failures } = await runFixture('out-of-scope', '--grep', 'B reuses');

        expect(passes).to.deep.equal([]);
        expect(sortedTitles(failures)).to.deep.equal(['Sibling suites B B reuses handle from A']);
        expect(failures[0]!.err.message).to.match(/^before hook "make server" has not run/v);
    });
});
