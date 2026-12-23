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

    test('A key returned again has only the later type', async () => {
        const { user, db } = await mergeContexts(
            { user: { id: 1, admin: true }, db: '<DB>' },
            { user: { id: 2 } }
        );

        // @ts-expect-error -- The later user has none
        expect(user.admin).to.equal(undefined);
        expect(user.id).to.equal(2);
        expect(db.length).to.equal(4);
    });

    test('A key returned again with another literal keeps the rest', async () => {
        const before: { status: 'open'; id: number } = { status: 'open', id: 1 };
        const after: { status: 'closed' } = { status: 'closed' };
        const { status, id } = await mergeContexts(before, after);

        expect(status satisfies 'closed').to.equal('closed');
        expect(id satisfies number).to.equal(1);
    });

    test('A key that may be left out keeps the earlier type too', async () => {
        const additional: { a?: string; b?: string } = {};
        const { a, b } = await mergeContexts({ a: 1 }, additional);

        // @ts-expect-error -- May be a number
        expect(a.length).to.equal(undefined);
        // @ts-expect-error -- May be missing
        expect(() => b.length).to.throw(TypeError);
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
