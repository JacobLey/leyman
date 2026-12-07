import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { ExpectedError, formatExpectedError, isExpectedError } from '#expected-error';

suite('ExpectedError', () => {
    test('name', () => {
        const error = new ExpectedError('Bad input');

        expect(error.name).to.equal('ExpectedError');
    });

    suite('isExpectedError', () => {
        test('An ExpectedError, or a subclass', () => {
            class SubclassError extends ExpectedError {
                public override readonly name = 'SubclassError';
            }

            expect(isExpectedError(new ExpectedError('Bad input'))).to.equal(true);
            expect(isExpectedError(new SubclassError('Bad input'))).to.equal(true);
        });

        test('An ExpectedError of another copy of entry-script', () => {
            const error = Object.assign(new Error('Bad input'), {
                [Symbol.for('entry-script.ExpectedError')]: true,
            });

            expect(isExpectedError(error)).to.equal(true);
        });

        test('Any other error', () => {
            expect(isExpectedError(new Error('A bug'))).to.equal(false);
            expect(isExpectedError({ message: 'Not an error' })).to.equal(false);
        });
    });

    suite('formatExpectedError', () => {
        test('Message alone', () => {
            expect(formatExpectedError(new ExpectedError('Bad input'))).to.equal('Bad input');
        });

        test('Stops at a cause seen before', () => {
            const inner = new Error('Inner');
            const outer = new ExpectedError('Outer', { cause: inner });
            // eslint-disable-next-line unicorn/no-error-property-assignment -- a cycle can only be made by assignment
            inner.cause = outer;

            expect(formatExpectedError(outer)).to.equal('Outer\nCaused by: Error: Inner');
        });

        test('Stops at a cycle further down the chain', () => {
            const second = new Error('Second');
            const first = new Error('First', { cause: second });
            // eslint-disable-next-line unicorn/no-error-property-assignment -- a cycle can only be made by assignment
            second.cause = first;

            expect(formatExpectedError(new ExpectedError('Outer', { cause: first }))).to.equal(
                'Outer\nCaused by: Error: First\nCaused by: Error: Second'
            );
        });
    });
});
