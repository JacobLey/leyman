import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const execAsync = promisify(exec);

suite('cli', () => {
    test('--help', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain(
            'Check the lifecycle stages and the tasks bound to them in turbo.json'
        );
        expect(result.stderr).to.equal('');
    });

    test('--help lists every command', async () => {
        const result = await execAsync('./bin.mjs --help');

        expect(result.stdout).to.contain('turbo-lifecycle lifecycle');
        expect(result.stdout).to.contain('turbo-lifecycle explain <package>');
    });

    test('--version', async () => {
        const result = await execAsync('./bin.mjs --version');

        expect(result.stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
        expect(result.stderr).to.equal('');
    });

    test('Unknown options', async () => {
        const thrown: unknown = await expect(
            execAsync('./bin.mjs --unknown --option')
        ).to.be.rejectedWith(Error);
        expect(thrown)
            .to.have.property('stderr')
            .that.includes('Unknown arguments: unknown, option');
    });

    for (const flags of ['--write --check', '--write --ci']) {
        test(`Refuses ${flags}`, async () => {
            await expect(execAsync(`./bin.mjs ${flags}`)).to.be.rejectedWith(/mutually exclusive/v);
        });
    }
});
