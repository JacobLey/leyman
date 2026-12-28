import { syncBuiltinESMExports } from 'node:module';
import { mock } from 'node:test';

export interface FakeClock {
    /**
     * Milliseconds since the clock was made.
     */
    readonly now: () => number;
    /**
     * Passes time up to `at`, a millisecond at a time, letting everything due by then happen.
     */
    readonly advanceTo: (at: number) => Promise<void>;
    /**
     * Goes back to the real time.
     */
    readonly restore: () => void;
}

/**
 * What `performance.now()` reads when the clock is made. Not 0, as a process has always run for a while by then.
 */
const madeAt = 1000;

const settled = async (): Promise<void> =>
    new Promise(resolve => {
        setImmediate(resolve);
    });

/**
 * Replaces `performance.now()` and `setTimeout` with a clock that only moves when the test says so. Anything else that
 * takes time, such as a real connection, must not be used until it is restored.
 *
 * @returns Clock, at 0
 */
export const fakeClock = (): FakeClock => {
    let now = 0;
    const performanceNow = mock.method(performance, 'now', () => madeAt + now);
    mock.timers.enable({ apis: ['setTimeout'] });
    // Names imported from `node:timers/promises` only follow the mock once told to
    syncBuiltinESMExports();
    return {
        now: () => now,
        advanceTo: async at => {
            await settled();
            while (now < at) {
                now++;
                mock.timers.tick(1);
                await settled();
            }
        },
        restore: () => {
            mock.timers.reset();
            syncBuiltinESMExports();
            performanceNow.mock.restore();
        },
    };
};
