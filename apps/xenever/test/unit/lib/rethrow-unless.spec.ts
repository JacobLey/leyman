import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { rethrowUnless } from '#internal/lib/rethrow-unless.js';

suite('rethrowUnless', () => {
    test('returns for an error of the class', () => {
        expect(() => {
            rethrowUnless(new RangeError('out of range'), RangeError);
        }).not.to.throw();
    });

    test('returns for an error of a subclass', () => {
        expect(() => {
            rethrowUnless(new RangeError('out of range'), Error);
        }).not.to.throw();
    });

    test('rethrows an error of another class', () => {
        const error = new TypeError('a bug');

        expect(() => {
            rethrowUnless(error, RangeError);
        })
            .to.throw()
            .that.equals(error);
    });

    test('rethrows a value that is not an error', () => {
        expect(() => {
            rethrowUnless('a string', RangeError);
        })
            .to.throw()
            .that.equals('a string');
    });
});
