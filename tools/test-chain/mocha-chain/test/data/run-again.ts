/**
 * Runs `run-again-suite.ts` twice in one Mocha instance, as StrykerJS does for every mutant, and prints what its hooks
 * and tests saw, and each run's number of failures, as JSON.
 */
import { fileURLToPath } from 'node:url';
import Mocha from 'mocha';

const mocha = new Mocha({ reporter: Mocha.reporters.Base });
mocha.cleanReferencesAfterRun(false);
mocha.addFile(fileURLToPath(import.meta.resolve('#test/data/run-again-suite.js')));
await mocha.loadFilesAsync();

const failures: number[] = [];
for (let i = 0; i < 2; i++) {
    failures.push(
        await new Promise<number>(resolve => {
            mocha.run(resolve);
        })
    );
}
// The same module Mocha loaded, so the same events
const { events } = await import('#test/data/run-again-suite.js');
process.stdout.write(JSON.stringify({ events, failures }));
