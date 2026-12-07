import type { AllowableAdditionalContext, CheckedAdditionalContext } from 'test-chain-core';
import { suite, test } from 'mocha';
import { expect } from '@leyman/expect';
import { mergeContexts } from '#internal/lib/merge-context.js';

suite('mergeContexts', () => {
    test('Ignores falsy additional context', async () => {
        const existing = { a: 1 };
        for (const additional of [undefined, null]) {
            expect(await mergeContexts(existing, additional)).to.equal(existing);
        }
    });

    test('Merges additional context over existing', async () => {
        expect(await mergeContexts({ a: 1, b: 2 }, { b: 3, c: 4 })).to.deep.equal({
            a: 1,
            b: 3,
            c: 4,
        });
    });

    test('Accepts promises', async () => {
        expect(
            await mergeContexts(Promise.resolve({ a: 1 }), Promise.resolve({ b: 2 }))
        ).to.deep.equal({ a: 1, b: 2 });
    });

    test('CheckedAdditionalContext rejects what fails at runtime', () => {
        const hook = <Additional extends AllowableAdditionalContext>(
            fn: () => Additional & CheckedAdditionalContext<Additional>
        ): unknown => fn;

        // @ts-expect-error
        hook(() => [1]);
        // @ts-expect-error
        hook(async () => new Set<number>());
        // @ts-expect-error
        hook(async () => 5);
        // @ts-expect-error
        hook(async () => Math.random() > 0.5);
        // @ts-expect-error
        hook(async () => (Math.random() > 0.5 ? { a: 1 } : 'a'));

        hook(() => ({ a: 1 }));
        hook(async () => ({ a: 1 }));
        hook(async () => {});
        hook(() => null);
    });
});
