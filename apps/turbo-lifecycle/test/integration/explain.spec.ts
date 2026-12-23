import type { Context } from 'mocha';
import type { Workspace } from '#test/helpers/workspace.js';
import { rm } from 'node:fs/promises';
import Path from 'node:path';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { bindings, createWorkspace, stages } from '#test/helpers/workspace.js';

/**
 * Runs turbo-lifecycle where it must fail, and resolves with what it printed.
 *
 * @param workspace - workspace to run in
 * @param args - command line arguments
 * @returns stderr
 */
const failure = async (workspace: Workspace, args: readonly string[]): Promise<string> => {
    const thrown = (await expect(workspace.lifecycle(args)).to.be.rejectedWith(Error)) as {
        stderr: string;
        code: number;
    };
    expect(thrown.code).to.equal(1);
    return thrown.stderr;
};

/**
 * Explains packages of the shared workspace, where:
 * - `b` depends on `a`, so its `build` runs after `a`'s;
 * - `b` has no `codegen` script, so nothing is bound to its `build:pre`;
 * - `lint` also runs after `codegen`, in the root `turbo.json`;
 * - `b`'s `turbo.json` makes its `unit` also run after `compile` of its dependencies;
 * - `c` has no scripts at all.
 */
suite('explain', () => {
    const withWorkspace = beforeEach(async function (this: Context) {
        this.timeout(30_000);
        const workspace = await createWorkspace();
        await Promise.all([
            workspace.write(
                'turbo.json',
                [
                    '{',
                    '  "$schema": "https://turborepo.dev/schema.json",',
                    '  "tasks": {',
                    '    "lint": { "dependsOn": ["codegen"] },',
                    '    "codegen": { "outputs": [] },',
                    '    "compile": { "outputs": [] },',
                    '    "unit": {}',
                    '  }',
                    '}',
                    '',
                ].join('\n')
            ),
            workspace.write('packages/b/package.json', {
                name: 'b',
                dependencies: { a: 'workspace:*' },
                scripts: { lint: 'eslint .', compile: 'tsc', unit: 'mocha' },
            }),
            workspace.write('packages/b/turbo.json', {
                extends: ['//'],
                tasks: { unit: { dependsOn: ['^compile'] } },
            }),
            workspace.write('packages/c/package.json', { name: 'c' }),
        ]);
        await workspace.lifecycle(['--write']);
        return { workspace };
    });

    withWorkspace.afterEach(async ({ workspace }) => {
        await workspace.remove();
    });

    withWorkspace.test(
        'Prints every stage of a package as Turborepo runs it',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            const { stdout } = await workspace.lifecycle(['explain', 'b']);

            expect(stdout).to.equal(
                [
                    'b',
                    '',
                    '1. check',
                    '   check:lint',
                    '     lint (also after: codegen)',
                    '',
                    '2. build',
                    '   after: ^build (a)',
                    '   build:pre (nothing bound)',
                    '   build:run',
                    '     compile',
                    '',
                    '3. test',
                    '   after: build',
                    '   test:run',
                    '     unit (also after: a#compile)',
                    '',
                    '4. verify',
                    '   after: check; test',
                    '',
                ].join('\n')
            );
        }
    );

    withWorkspace.test(
        'Prints a stage and the stages it runs after',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            const { stdout } = await workspace.lifecycle(
                ['explain', 'a', 'test', '--cwd', '../..'],
                {
                    cwd: 'packages/a',
                }
            );

            expect(stdout).to.equal(
                [
                    'a',
                    '',
                    '1. build',
                    '   after: ^build (no upstream packages)',
                    '   build:pre',
                    '     codegen',
                    '   build:run',
                    '     compile',
                    '',
                    '2. test',
                    '   after: build',
                    '   test:run',
                    '     unit',
                    '',
                ].join('\n')
            );
        }
    );

    withWorkspace.test(
        'Prints every hook with nothing bound for a package without scripts',
        async function (this: Context, { workspace }) {
            this.timeout(30_000);

            const { stdout } = await workspace.lifecycle(['explain', 'c']);

            expect(stdout).to.equal(
                [
                    'c',
                    '',
                    '1. check',
                    '   check:lint (nothing bound)',
                    '',
                    '2. build',
                    '   after: ^build (no upstream packages)',
                    '   build:pre (nothing bound)',
                    '   build:run (nothing bound)',
                    '',
                    '3. test',
                    '   after: build',
                    '   test:run (nothing bound)',
                    '',
                    '4. verify',
                    '   after: check; test',
                    '',
                ].join('\n')
            );
        }
    );

    suite('Fails', () => {
        withWorkspace.test('On an unknown package', async ({ workspace }) => {
            expect(await failure(workspace, ['explain', 'd'])).to.equal('Package d not found\n');
        });

        withWorkspace.test('On an unknown stage', async ({ workspace }) => {
            expect(await failure(workspace, ['explain', 'b', 'build:run'])).to.equal(
                'Stage build:run not found. Stages: check, build, test, verify\n'
            );
        });

        withWorkspace.test('When turbo.json is out of date', async ({ workspace }) => {
            await workspace.write('lifecycle.json', {
                stages: {
                    ...stages,
                    build: { dependsOn: ['^build'], hooks: ['pre', 'run', 'post'] },
                },
                bindings,
            });

            expect(await failure(workspace, ['explain', 'b'])).to.equal(
                'These files are out of date with lifecycle.json:\n  turbo.json\nTo update them, run turbo-lifecycle --write\n'
            );
        });

        withWorkspace.test('With a stack trace on an unexpected error', async ({ workspace }) => {
            // A broken install, which no message of turbo-lifecycle's could explain
            await rm(Path.join(workspace.root, 'node_modules/turbo'));
            await workspace.write('node_modules/turbo/package.json', { name: 'turbo' });

            expect(await failure(workspace, ['explain', 'b'])).to.match(/TypeError.*\n\s+at /v);
        });

        withWorkspace.test('On a missing config file', async ({ workspace }) => {
            expect(
                await failure(workspace, ['explain', 'b', '--config-file', 'stages.json'])
            ).to.equal(
                'stages.json not found. Create it with your stages and bindings, or pass its path with --config-file\n'
            );
        });
    });
});
