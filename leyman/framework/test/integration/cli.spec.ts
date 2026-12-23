import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { afterEach, suite, test } from 'mocha-chain';
import { writeRepo } from '#test/lib/repo.js';

const execFileAsync = promisify(execFile);

suite('cli', () => {
    const removes: (() => Promise<void>)[] = [];

    afterEach(async () => {
        await Promise.all(removes.splice(0).map(async remove => remove()));
    });

    test('--help lists the commands', async () => {
        const { stdout } = await execFileAsync('./bin.mjs', ['--help']);

        expect(stdout).to.include('leyman-framework audit');
    });

    test('--version', async () => {
        const { stdout } = await execFileAsync('./bin.mjs', ['--version']);

        expect(stdout).to.match(/^\d+\.\d+\.\d+\n$/v);
    });

    test('Fails without a command', async () => {
        const thrown: unknown = await expect(execFileAsync('./bin.mjs', [])).to.be.rejectedWith(
            Error
        );
        expect(thrown).to.have.property('stderr').that.includes('Not enough non-option arguments');
    });

    test('Audits a repository, and points at the skill it ships', async () => {
        const { root, remove } = await writeRepo({});
        removes.push(remove);

        const { stdout } = await execFileAsync('./bin.mjs', [
            'audit',
            '--cwd',
            root,
            '--offline',
            '--tier',
            '4',
        ]);

        expect(stdout).to.include(`Audit of ${root}\n`);
        expect(stdout).to.include('Meets tier 4: Devcontainer, CI and skills.');
        const skill = /audit skill: (?<path>\S+)$/v.exec(stdout.trim())!.groups!.path!;
        expect(await readFile(skill, 'utf8')).to.include('name: framework-audit');
    });

    test('Fails below the tier asked for', async () => {
        const { root, remove } = await writeRepo({ 'biome.json': null });
        removes.push(remove);

        const thrown: unknown = await expect(
            execFileAsync('./bin.mjs', ['audit', '--cwd', root, '--offline', '--tier', '2'])
        ).to.be.rejectedWith(Error);
        expect(thrown).to.have.property('code', 1);
        expect(thrown).to.have.property('stdout').that.includes('Meets tier 1: Checks.');
    });

    test('Reports a repository it cannot read', async () => {
        const { root, remove } = await writeRepo({}, {});
        removes.push(remove);

        const thrown: unknown = await expect(
            execFileAsync('./bin.mjs', ['audit', '--cwd', root, '--offline'])
        ).to.be.rejectedWith(Error);
        expect(thrown).to.have.property('code', 1);
        expect(thrown)
            .to.have.property('stderr')
            .that.includes(`Could not audit ${root}`)
            .and.includes(`No package.json in ${root}`)
            .and.not.match(/^ {4}at /mv);
    });

    test("Prints an error it doesn't expect as Node.js does", async () => {
        const { root, remove } = await writeRepo({ 'nx.json': null });
        removes.push(remove);
        await mkdir(Path.join(root, 'nx.json'));

        const thrown: unknown = await expect(
            execFileAsync('./bin.mjs', ['audit', '--cwd', root, '--offline'])
        ).to.be.rejectedWith(Error);
        expect(thrown)
            .to.have.property('stderr')
            .that.includes('EISDIR')
            .and.not.include('Could not audit');
    });
});
