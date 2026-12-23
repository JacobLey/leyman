import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { answerEach, rowEach } from '#internal/data/answer.js';

suite('Answers', () => {
    test('Answers every key a row fact is asked for, with its absent value for one nothing was found for', () => {
        const keys = [{ orgId: 2 }, { orgId: null }, { orgId: 1 }];
        const found = new Map<number | null, readonly number[]>([
            [1, [1, 9]],
            [2, [2]],
        ]);
        expect(answerEach(keys, key => key.orgId, found, [])).to.deep.equal([
            { key: { orgId: 2 }, value: [2] },
            { key: { orgId: null }, value: [] },
            { key: { orgId: 1 }, value: [1, 9] },
        ]);
    });

    test('Puts the rows found in the order of the keys, with null for a key that has none', () => {
        const [first, second] = [
            { id: 1, title: 'Plan' },
            { id: 2, title: 'Budget' },
        ];
        expect(rowEach([{ id: 2 }, { id: 3 }, { id: 1 }], [first, second])).to.deep.equal([
            second,
            null,
            first,
        ]);
    });
});
