import { execFile } from 'node:child_process';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const execFileAsync = promisify(execFile);

/**
 * Runs a test script with Node, as its entry point.
 *
 * @param name - file in the test data directory
 * @param args - arguments of the script
 * @returns its exit code and output
 */
const runScript = async (
    name: string,
    ...args: readonly string[]
): Promise<{ code: number; stderr: string; stdout: string }> => {
    try {
        const { stderr, stdout } = await execFileAsync(process.execPath, [
            Path.resolve(import.meta.dirname, '../data', name),
            ...args,
        ]);
        return { code: 0, stderr, stdout };
    } catch (error) {
        const { code, stderr, stdout } = error as { code: number; stderr: string; stdout: string };
        return { code, stderr, stdout };
    }
};

suite('Entry point', () => {
    test('An ExpectedError prints its message and causes, without a stack', async () => {
        const result = await runScript('entry-script-expected-error.js');

        expect(result).to.deep.equal({
            code: 1,
            stderr: [
                'The input is not valid',
                'Caused by: TypeError: Expected a number',
                "Caused by: 'not a number'",
                '',
            ].join('\n'),
            stdout: '',
        });
    });

    test('Any other error prints its stack', async () => {
        const result = await runScript('entry-script-unexpected-error.js');

        expect(result.code).to.equal(1);
        // The frame of the static `main` that threw. Node.js 22.12, with source maps, names its class `Function`
        expect(result.stderr).to.match(
            /^Error: A bug\n {4}at (?:Function|UnexpectedFailure)\.main /mv
        );
    });

    test('An EntryScript exported only by name fails, rather than doing nothing', async () => {
        const result = await runScript('entry-script-no-default.js');

        expect(result).to.deep.equal({
            code: 1,
            stderr: `${Path.resolve(import.meta.dirname, '../data/entry-script-no-default.js')} has no default export, so its EntryScript "ForgotDefault" did not run. Export it as the default: \`export default ForgotDefault;\`\n`,
            stdout: '',
        });
    });

    test('The wrong form names the class, and the fix', async () => {
        const result = await runScript('entry-script-static-invalid.js');

        expect(result.code).to.equal(1);
        expect(result.stderr).to.contain(
            'MainNotImplementedError: The static main() is not implemented on EntryScriptInstance. Implement static main(argv), or, if it implements main(argv) on its instances, export an instance as the default: `export default new EntryScriptInstance();`'
        );
    });

    test('An ExpectedError exits while something is open, once all output is written', async () => {
        const result = await runScript('entry-script-expected-error-with-timer.js');

        expect(result.code).to.equal(1);
        expect(result.stderr).to.equal('The input is not valid\n');
        expect(result.stdout).to.have.length(500_000);
    });

    suite('A main() that never settles', () => {
        test('Fails when the process runs out of work', async () => {
            const result = await runScript('entry-script-never-settles.js');

            expect(result).to.deep.equal({
                code: 13,
                stderr: `${Path.resolve(import.meta.dirname, '../data/entry-script-never-settles.js')} ended before its main() did: main() is waiting for something that never happens\n`,
                stdout: '',
            });
        });

        test('Can exit by itself', async () => {
            const success = { code: 0, stderr: '', stdout: '' };

            expect(await runScript('entry-script-never-settles.js', 'exit')).to.deep.equal(success);
        });

        test('Can exit from work started once the process had none', async () => {
            const success = { code: 0, stderr: '', stdout: '' };

            expect(await runScript('entry-script-never-settles.js', 'exitLater')).to.deep.equal(
                success
            );
            expect(
                await runScript('entry-script-never-settles.js', 'exitOnceListening')
            ).to.deep.equal(success);
            // By a listener added before `main` runs
            expect(await runScript('entry-script-listens-early.js')).to.deep.equal(success);
        });

        test('Keeps an exit code that was set', async () => {
            const result = await runScript('entry-script-never-settles.js', 'exitCode');

            expect(result).to.deep.equal({ code: 3, stderr: '', stdout: '' });
        });

        test('Is only judged once the process ends', async () => {
            const result = await runScript('entry-script-settles-late.js');

            expect(result).to.deep.equal({ code: 0, stderr: '', stdout: 'settled\n' });
        });
    });

    test('Runs a script named as Node.js accepts it', async () => {
        const success = { code: 0, stderr: '', stdout: 'a b\n' };

        // A directory, and a file without its extension
        expect(await runScript('directory', 'a', 'b')).to.deep.equal(success);
        expect(await runScript('directory/index', 'a', 'b')).to.deep.equal(success);
    });

    test('A script that succeeds exits with code 0', async () => {
        const result = await runScript('entry-script-static.js');

        expect(result).to.deep.equal({ code: 0, stderr: '', stdout: '' });
    });
});
