import { execFile } from 'node:child_process';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const execFileAsync = promisify(execFile);

const bin = Path.join(import.meta.dirname, '../../bin.mjs');
const cwd = Path.join(import.meta.dirname, '../../test/data/package');

const run = async (...args: string[]): Promise<{ stdout: string; stderr: string }> =>
    execFileAsync(bin, args, { cwd });

const failure = async (...args: string[]): Promise<unknown> =>
    expect(run(...args)).to.be.rejectedWith(Error);

suite('cli', () => {
    test('--help', async () => {
        const result = await run('--help');

        expect(result.stdout).to.contain('Type-check the TypeScript blocks');
        expect(result.stderr).to.equal('');
    });

    test('--version', async () => {
        const result = await run('--version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
    });

    test('Checks README.md by default', async () => {
        const result = await run();

        expect(result.stdout).to.equal(
            'README.md: 6 TypeScript block(s) compile, 1 not checked (@noErrors)\n'
        );
        expect(result.stderr).to.equal('');
    });

    test('Says nothing of @noErrors when no block has it', async () => {
        const result = await run('--readme', 'one.md');

        expect(result.stdout).to.equal('one.md: 1 TypeScript block(s) compile\n');
    });

    test('Fails with each problem', async () => {
        const thrown = await failure('--readme', 'wrong.md');

        expect(thrown).to.have.property('code', 1);
        expect(thrown)
            .to.have.property('stderr')
            .that.contains("wrong.md:20:25 - error TS2304: Cannot find name 'notDeclared'.");
    });

    test('Fails on a malformed twoslash comment', async () => {
        const thrown = await failure('--readme', 'malformed.md');

        expect(thrown)
            .to.have.property('stderr')
            .that.contains('malformed.md:3: a twoslash comment opens with a line');
    });

    test('Rejects unknown options', async () => {
        const thrown = await failure('--unknown');

        expect(thrown).to.have.property('stderr').that.contains('Unknown argument: unknown');
    });
});
