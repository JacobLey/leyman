import { createServer } from 'node:net';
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

/**
 * Fails with a timer still running, and more output than a pipe holds.
 *
 * @override
 */
export class ExpectedFailureWithTimer extends EntryScript {
    public static override async main(): Promise<void> {
        setInterval(() => {}, 1000);
        process.stdout.write('x'.repeat(500_000));
        throw new ExpectedError('The input is not valid');
    }
}

const exit = (): void => {
    // eslint-disable-next-line unicorn/no-process-exit -- A script that decides how it ends
    process.exit();
};

/**
 * Exits from a timer that is due before the event loop gets to anything else.
 */
export const exitOnceDue = (): void => {
    setTimeout(exit, 1);
    const due = performance.now() + 5;
    while (performance.now() < due) {
        // Keeps the process busy until then
    }
};

const endings: Partial<Record<string, () => void>> = {
    exit: () => {
        setTimeout(exit, 0);
    },
    // Starts more work once the process has none, and exits from there
    exitLater: () => {
        process.once('beforeExit', exitOnceDue);
    },
    exitOnceListening: () => {
        process.once('beforeExit', () => {
            createServer().listen(0, exit);
        });
    },
    exitCode: () => {
        process.exitCode = 3;
    },
};

/**
 * Never settles. Its argument names how it ends instead, if it does anything about it.
 *
 * @override
 */
export class NeverSettles extends EntryScript {
    public static override async main([ending = '']: string[]): Promise<void> {
        endings[ending]?.();
        await new Promise(() => {});
    }
}

/**
 * Only settles once the process ran out of work, and a listener gave it more.
 *
 * @override
 */
export class SettlesLate extends EntryScript {
    public static override async main(): Promise<void> {
        await new Promise<void>(resolve => {
            process.once('beforeExit', () => {
                setTimeout(resolve, 1);
            });
        });
        process.stdout.write('settled\n');
    }
}
