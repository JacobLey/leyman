import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { refusalOf } from '#internal/cases.js';

suite('refusalOf', () => {
    const refused = async (): Promise<never> => {
        throw new Error('refused');
    };

    test('is null for a call that resolves', async () => {
        expect(await refusalOf(async () => 'rows')).to.equal(null);
    });

    test('is the message of a call that rejects', async () => {
        expect(await refusalOf(refused)).to.equal('refused');
    });

    test('is what it is told to say of the error', async () => {
        expect(await refusalOf(refused, error => `Refused: ${String(error)}`)).to.equal(
            'Refused: Error: refused'
        );
    });
});
