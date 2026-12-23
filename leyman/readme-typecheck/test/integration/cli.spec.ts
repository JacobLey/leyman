import { execFile } from 'node:child_process';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';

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

    test('Fails when there is nothing to check', async () => {
        const thrown = await failure('--readme', 'no-typescript.md');

        expect(thrown)
            .to.have.property('stderr')
            .that.contains(
                'no-typescript.md: no ts block to check, so the package needs no readme-typecheck'
            );
    });

    suite('With an UPGRADING.md', () => {
        const withPackage = beforeEach(async () => {
            const root = await mkdtemp(Path.join(tmpdir(), 'readme-typecheck-'));
            await cp(cwd, root, { recursive: true });
            await cp(Path.join(cwd, 'no-typescript.md'), Path.join(root, 'README.md'));
            return { root };
        });
        withPackage.afterEach(async ({ root }) => {
            await rm(root, { recursive: true });
        });

        withPackage.test('Checks it too', async ({ root }) => {
            await cp(Path.join(cwd, 'wrong.md'), Path.join(root, 'UPGRADING.md'));
            const thrown: unknown = await expect(
                execFileAsync(bin, [], { cwd: root })
            ).to.be.rejectedWith(Error);
            expect(thrown)
                .to.have.property('stderr')
                .that.contains(
                    "UPGRADING.md:20:25 - error TS2304: Cannot find name 'notDeclared'."
                );

            // A README may have none when its upgrade notes do
            await cp(Path.join(cwd, 'one.md'), Path.join(root, 'UPGRADING.md'));
            const { stdout } = await execFileAsync(bin, [], { cwd: root });
            expect(stdout).to.equal(
                'README.md: 0 TypeScript block(s) compile\nUPGRADING.md: 1 TypeScript block(s) compile\n'
            );
        });

        withPackage.test('Fails when neither has a TypeScript block', async ({ root }) => {
            await cp(Path.join(cwd, 'no-typescript.md'), Path.join(root, 'UPGRADING.md'));
            const thrown: unknown = await expect(
                execFileAsync(bin, [], { cwd: root })
            ).to.be.rejectedWith(Error);
            expect(thrown)
                .to.have.property('stderr')
                .that.contains('README.md and UPGRADING.md: no ts block to check');
        });
    });

    test('Rejects unknown options', async () => {
        const thrown = await failure('--unknown');

        expect(thrown).to.have.property('stderr').that.contains('Unknown argument: unknown');
    });
});
