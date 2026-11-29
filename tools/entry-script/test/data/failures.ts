import { EntryScript, ExpectedError } from 'entry-script';
import { tracker } from './tracker.js';

/**
 * @override
 */
export class ExpectedFailure extends EntryScript {
    public static override async main(): Promise<void> {
        throw new ExpectedError('The input is not valid', {
            cause: new TypeError('Expected a number', { cause: 'not a number' }),
        });
    }
}

/**
 * @override
 */
export class UnexpectedFailure extends EntryScript {
    public static override async main(): Promise<void> {
        throw new Error('A bug');
    }
}

/**
 * @override
 */
export class ForgotDefault extends EntryScript {
    public static override async main(): Promise<void> {
        tracker.value = this;
    }
}
