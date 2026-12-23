import type { Context } from 'mocha';
import { execFile } from 'node:child_process';
import { access, cp, mkdir, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import Os from 'node:os';
import Path from 'node:path';
import { promisify } from 'node:util';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';

const execFileAsync = promisify(execFile);

const packageRoot = Path.join(import.meta.dirname, '../..');
const bin = Path.join(packageRoot, 'bin.mjs');

const isPresent = async (path: string): Promise<boolean> => {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
};

interface Report {
    files: Record<string, { mutants: { replacement: string; status: string }[] }>;
}

suite('A StrykerJS run', () => {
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
        return { work, tmp, run };
    });

    withWork.afterEach(async ({ work }) => {
        await rm(work, { recursive: true, force: true });
    });

    const withFixture = withWork.beforeEach(async ({ work }) => {
        // The fixture's tests import what this package has installed
        const fixture = Path.join(work, 'package');
        await cp(Path.join(packageRoot, 'test/data/package'), fixture, { recursive: true });
        await symlink(Path.join(packageRoot, 'node_modules'), Path.join(fixture, 'node_modules'));
        return { fixture };
    });

    withFixture.test(
        'Reports each mutant no test killed',
        async function (this: Context, { fixture, tmp, run }) {
            this.timeout(60_000);

            const result = await run(fixture);

            const reports = Path.join(tmp, 'leyman-mutation', '@fixture+mutation', 'reports');
            expect(result.stdout).to.match(
                new RegExp(
                    `Reports: ${RegExp.escape(Path.join(reports, 'mutation.html'))}\n {9}${RegExp.escape(Path.join(reports, 'mutation.json'))}\n$`,
                    'v'
                )
            );
            expect(await isPresent(Path.join(reports, 'mutation.html'))).to.equal(true);
            const report = JSON.parse(
                await readFile(Path.join(reports, 'mutation.json'), 'utf8')
            ) as Report;
            const mutants = report.files['src/sign.ts']?.mutants ?? [];
            expect(
                mutants.filter(({ status }) => status === 'Survived').map(m => m.replacement)
            ).to.deep.equal(['n >= 0']);
            expect(mutants.filter(({ status }) => status === 'Killed')).to.have.length.above(0);
            // The sandbox is deleted after a run that completes
            expect(
                await isPresent(Path.join(tmp, 'leyman-mutation', '@fixture+mutation', 'sandboxes'))
            ).to.equal(false);
            // Nothing is written in the package
            expect(await isPresent(Path.join(fixture, 'dist'))).to.equal(false);
            expect(await isPresent(Path.join(fixture, 'reports'))).to.equal(false);
        }
    );
});
