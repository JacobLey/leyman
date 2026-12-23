import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const execAsync = promisify(exec);

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('Inject Nx targets as high level workflows');
        expect(result.stderr).to.equal('');
    });

    test('--help lists every command', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('nx-lifecycle lifecycle');
        expect(result.stdout).to.contain('nx-lifecycle explain <project> [stage]');
    });

    test('--help lists the options as the README names them', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('--config-file').and.contain('--dry-run');
    });

    test('--version', async () => {
        const result = await execAsync('./bin.mjs --version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
        expect(result.stderr).to.equal('');
    });

    suite('commands', () => {
        suite('default/lifecycle', () => {
            test('unknown options', async () => {
                const thrown: unknown = await expect(
                    execAsync('./bin.mjs --unknown --option')
                ).to.be.rejectedWith(Error);
                expect(thrown)
                    .to.have.property('stderr')
                    .that.includes('Unknown arguments: unknown, option');
            });

            for (const flags of [
                '--write --check',
                '--write --ci',
                '--unsafe-check-in-ci --write',
                '--unsafe-check-in-ci --check',
                '--unsafe-check-in-ci --ci',
                '--unsafe-check-in-ci --no-check',
                '--unsafe-check-in-ci --no-ci',
            ]) {
                test(`Refuses ${flags}`, async () => {
                    await expect(execAsync(`./bin.mjs ${flags}`)).to.be.rejectedWith(
                        /mutually exclusive/v
                    );
                });
            }
        });
    });
});
