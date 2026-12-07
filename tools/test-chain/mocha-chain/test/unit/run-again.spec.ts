import type { Context } from 'mocha';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

suite('Suites run again in one Mocha instance', () => {
    test('Hooks and tests get the context of the latest run', async function (this: Context) {
        this.timeout(10_000);

        const { stdout } = await promisify(execFile)(process.execPath, [
            fileURLToPath(import.meta.resolve('#test/data/run-again.js')),
        ]);

        expect(JSON.parse(stdout)).to.deep.equal({
            events: ['before 1', 'test 1', 'after 1', 'before 2', 'test 2', 'after 2'],
            failures: [0, 0],
        });
    });
});
