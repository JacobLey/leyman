/**
 * A suite run twice in one Mocha instance by `run-again.ts`, recording what its hooks and tests see.
 */
import { before, suite } from 'mocha-chain';

export const events: string[] = [];
const counter = { runs: 0 };

const withRun = before(() => {
    counter.runs++;
    events.push(`before ${counter.runs}`);
    return { run: counter.runs };
});
withRun.after(({ run }) => {
    events.push(`after ${run}`);
});

suite('Run again', () => {
    withRun.test('Sees the context of this run', ({ run }) => {
        events.push(`test ${run}`);
    });
});
