import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';

const execFileAsync = promisify(execFile);

const bin = Path.join(import.meta.dirname, '../../bin.mjs');

suite('cli', () => {
    const withWork = beforeEach(async () => {
        const work = await mkdtemp(Path.join(Os.tmpdir(), 'leyman-mutation-cli-'));
        const tmp = Path.join(work, 'tmp');
        await mkdir(tmp);
        const run = async (
            cwd: string,
            ...args: string[]
        ): Promise<{ stdout: string; stderr: string }> =>
            execFileAsync(bin, args, {
                cwd,
                // eslint-disable-next-line n/no-process-env -- os.tmpdir() reads TMPDIR, so each run writes in this test's directory
                env: { ...process.env, TMPDIR: tmp },
            });
        return { work, run };
    });

    withWork.afterEach(async ({ work }) => {
        await rm(work, { recursive: true, force: true });
    });

    withWork.test('--help', async ({ work, run }) => {
        const result = await run(work, '--help');

        expect(result.stdout).to.contain('Mutation test the package in the current directory');
        expect(result.stderr).to.equal('');
    });

    withWork.test('Fails on an unknown option', async ({ work, run }) => {
        const thrown: unknown = await expect(run(work, '--unknown')).to.be.rejectedWith(Error);

        expect(thrown).to.have.property('code', 1);
        expect(thrown).to.have.property('stderr').that.contains('Unknown argument: unknown');
    });

    withWork.test('Fails on a package without tests', async ({ work, run }) => {
        await writeFile(Path.join(work, 'package.json'), JSON.stringify({ name: 'untested' }));

        const thrown: unknown = await expect(run(work)).to.be.rejectedWith(Error);

        expect(thrown).to.have.property('code', 1);
        expect(thrown)
            .to.have.property('stderr')
            .that.equals(
                'untested has no tests to run: neither test/unit/ nor test/integration/ exists\nCaused by: MutationConfigError: untested has no tests to run: neither test/unit/ nor test/integration/ exists\n'
            );
    });

    withWork.test('Lets an unexpected error through', async ({ work, run }) => {
        await writeFile(Path.join(work, 'package.json'), '{');

        const thrown: unknown = await expect(run(work)).to.be.rejectedWith(Error);

        expect(thrown).to.have.property('code', 1);
        expect(thrown).to.have.property('stderr').that.contains('SyntaxError');
    });
});
