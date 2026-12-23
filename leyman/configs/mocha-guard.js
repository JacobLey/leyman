import process from 'node:process';

/**
 * Loaded by Mocha before the tests, from `mocharc.js`.
 *
 * Fails the test that is running when a promise rejects with nothing handling it. While Mocha runs it listens for
 * unhandled rejections, which turns off Node.js's own crash, and only emits them again: with no other listener, they
 * are lost (https://github.com/mochajs/mocha/blob/v12.0.3/lib/runner.js#L218-L240). An exception thrown here is
 * uncaught, which Mocha reports.
 */
process.on('unhandledRejection', reason => {
    throw reason;
});

let hasFinished = false;

/**
 * Fails a process that ends before Mocha does, which otherwise exits with 0: a test, or the code it runs, called
 * `process.exit()`, or a spec's top-level `await` never settled, so nothing was left to keep Node.js running.
 */
process.on('exit', () => {
    if (!hasFinished && !process.exitCode) {
        console.error(
            'The process ended before Mocha finished: something called process.exit(), or an await never settled.'
        );
        process.exitCode = 1;
    }
});

/**
 * Called by Mocha once every test has run, whether they passed or not, with the runner as `this`.
 */
export const mochaGlobalTeardown = function () {
    hasFinished = true;
    if (this.total === 0) {
        console.error('No tests ran: there are none, or none match --grep.');
    }
};
