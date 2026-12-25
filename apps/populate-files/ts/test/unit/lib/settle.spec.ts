import { setTimeout } from 'node:timers/promises';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { settleInOrder } from '#internal/lib/settle.js';

const rejectAfter = async (ms: number, message: string): Promise<never> => {
    await setTimeout(ms);
    throw new Error(message);
};

suite('settleInOrder', () => {
    test('Gives every value in order', async () => {
        expect(await settleInOrder([setTimeout(5, 'a'), Promise.resolve('b')])).to.deep.equal([
            'a',
            'b',
        ]);
    });

    test('Fails with the first error in order, not in time', async () => {
        await expect(
            settleInOrder([rejectAfter(5, 'first'), rejectAfter(0, 'second')])
        ).to.be.rejectedWith(Error, 'first');
    });
});
