import { mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
    checkPackage,
    CheckPackageDirectoryError,
    CheckPackageError,
    CheckPackagePackError,
    CheckPackageRootError,
    CheckPackageTscError,
    defaultNotPublished,
} from '@leyman/check-package';
import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { createWorkspace, goodPackage, npmStandIn, tsc, withEnv } from './lib/fixtures.js';

suite('checkPackage', () => {
    const withWorkspace = beforeEach(createWorkspace);
    withWorkspace.afterEach(async ({ tmpDir }) => {
        await tmpDir.cleanup();
    });

    withWorkspace.test('Finds no problems in a good package', async ({ cwd, writeFiles }) => {
        await writeFiles(goodPackage());

        expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.equal({
            problems: [],
            suggestions: [],
            filesOnly: false,
        });
    });

    withWorkspace.test('Takes the package and tsc as URLs', async ({ cwd, writeFiles }) => {
        await writeFiles(goodPackage());

        const { problems } = await checkPackage({
            cwd: pathToFileURL(cwd),
            profile: 'esm-only',
            tsc: pathToFileURL(tsc),
        });

        expect(problems).to.deep.equal([]);
    });

    withWorkspace.test('Checks CommonJS resolution by default', async ({ cwd, writeFiles }) => {
        await writeFiles(goodPackage());

        const { problems } = await checkPackage({ cwd, tsc });

        expect(problems.some(problem => problem.includes('(node16-cjs)'))).to.equal(true);
    });

    suite('On a floor that can require() ES modules', () => {
        withWorkspace.test(
            "Doesn't check node10, or require() resolving to ESM",
            async ({ cwd, writeFiles }) => {
                for (const node of ['>=22.12.0', '>=23', '>=24']) {
                    await writeFiles(goodPackage({ engines: { node } }));

                    expect(await checkPackage({ cwd, tsc })).to.deep.include({ problems: [] });
                }
            }
        );

        withWorkspace.test(
            "Doesn't report a problem only node10 has",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        engines: { node: '>=22.12.0' },
                        imports: { '#answer': './dist/answer.js' },
                    }),
                    'pkg/dist/index.d.ts': "export { answer } from '#answer';\n",
                    'pkg/dist/answer.js': 'export const answer = 42;\n',
                    'pkg/dist/answer.d.ts': 'export declare const answer: number;\n',
                });

                expect(await checkPackage({ cwd, tsc })).to.deep.include({ problems: [] });
            }
        );

        withWorkspace.test('Still checks the rest of CommonJS', async ({ cwd, writeFiles }) => {
            await writeFiles({
                ...goodPackage({
                    engines: { node: '>=22.12.0' },
                    exports: {
                        '.': {
                            require: {
                                types: './dist/index.d.ts',
                                default: './dist/index.cjs',
                            },
                            default: './dist/index.js',
                        },
                    },
                }),
                'pkg/dist/index.cjs': 'exports.answer = 42;\n',
            });

            const { problems } = await checkPackage({ cwd, tsc });

            expect(problems).to.include(
                'attw (node16-cjs): 👺 Import resolved to an ESM type declaration file, but a CommonJS JavaScript file. https://github.com/arethetypeswrong/arethetypeswrong.github.io/blob/main/docs/problems/FalseESM.md'
            );
        });

        withWorkspace.test(
            'Needs every version allowed to have it',
            async ({ cwd, writeFiles }) => {
                for (const node of ['>=22.11.0', '>=20.19.0', 'not a range']) {
                    await writeFiles(goodPackage({ engines: { node } }));

                    const { problems } = await checkPackage({ cwd, tsc });

                    expect(problems.some(problem => problem.includes('(node16-cjs)'))).to.equal(
                        true
                    );
                }
            }
        );
    });

    withWorkspace.test(
        'Reports a problem in a file, outside any entry point',
        async ({ cwd, writeFiles }) => {
            await writeFiles({
                ...goodPackage({ imports: { '#answer': './dist/answer.js' } }),
                'pkg/dist/index.d.ts': "export { answer } from '#answer';\n",
                'pkg/dist/answer.js': 'export const answer = 42;\n',
                'pkg/dist/answer.d.ts': 'export declare const answer: number;\n',
            });

            const { problems } = await checkPackage({ cwd, tsc });

            expect(problems).to.include(
                'attw dist/index.d.ts importing "#answer" (node10): 🥴 Import found in a type declaration file failed to resolve. Either this indicates that runtime resolution errors will occur, or (more likely) the types misrepresent the contents of the JavaScript files. https://github.com/arethetypeswrong/arethetypeswrong.github.io/blob/main/docs/problems/InternalResolutionError.md'
            );
        }
    );

    withWorkspace.test('Reports a package without types', async ({ cwd, writeFiles }) => {
        await writeFiles(
            Object.fromEntries(
                Object.entries(goodPackage({ types: undefined })).filter(
                    ([path]) => path !== 'pkg/dist/index.d.ts'
                )
            )
        );

        const { problems } = await checkPackage({ cwd, profile: 'esm-only' });

        expect(problems).to.deep.equal(['attw: the package has no types']);
    });

    withWorkspace.test('Needs no types for a command', async ({ cwd, writeFiles }) => {
        await writeFiles({
            'pkg/package.json': JSON.stringify({
                name: 'command',
                version: '1.0.0',
                type: 'module',
                engines: { node: '>=22' },
                license: 'MIT',
                bin: { command: './bin.mjs' },
                files: ['bin.mjs'],
            }),
            'pkg/bin.mjs': '#!/usr/bin/env node\n',
        });

        expect(await checkPackage({ cwd })).to.deep.include({ problems: [] });
    });

    withWorkspace.test('Exports files that are not code', async ({ cwd, writeFiles }) => {
        await writeFiles({
            ...goodPackage({
                exports: {
                    '.': './dist/index.js',
                    './styles.css': { default: './dist/styles.css' },
                    './icons/*.svg': './dist/icons/*.svg',
                    './data.json': './dist/data.json',
                },
            }),
            'pkg/dist/styles.css': 'a {}\n',
            'pkg/dist/icons/a.svg': '<svg/>\n',
            'pkg/dist/data.json': '{}\n',
        });

        expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
            problems: [],
        });

        await writeFiles(goodPackage({ exports: './dist/styles.css', types: undefined }));

        expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
            problems: [],
        });
    });

    withWorkspace.test('Reports an import that is not installed', async ({ cwd, writeFiles }) => {
        await writeFiles({
            ...goodPackage({ devDependencies: { local: '^1' } }),
            'pkg/dist/index.js': "import { number } from 'local';\nexport const answer = number;\n",
            'pkg/node_modules/local/package.json': JSON.stringify({ name: 'local' }),
        });

        const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

        expect(problems).to.deep.equal([
            'imports: "local" isn\'t in "dependencies", "peerDependencies" or "optionalDependencies", but dist/index.js:1 imports it.',
        ]);
    });

    suite('A README longer than npm shows', () => {
        const problem =
            'readme: "README.md" has about 70,000 characters, and npm shows only the first 65,536. Shorten it, such as by moving its reference to a page it links to.';

        withWorkspace.test('Is reported, and can be accepted', async ({ cwd, writeFiles }) => {
            await writeFiles({ ...goodPackage(), 'pkg/README.md': 'a'.repeat(70_000) });

            const options = { profile: 'esm-only', cwd, tsc } as const;
            const [reported, accepted] = await Promise.all([
                checkPackage(options),
                checkPackage({ ...options, accept: [{ problem, reason: 'Read on GitHub' }] }),
            ]);

            expect(reported.problems).to.deep.equal([problem]);
            expect(accepted.problems).to.deep.equal([]);
            expect(accepted.suggestions).to.deep.equal([`accepted (Read on GitHub): ${problem}`]);
        });

        withWorkspace.test('Is reported for files only', async ({ cwd, writeFiles }) => {
            await writeFiles({
                'pkg/package.json': JSON.stringify({
                    name: 'configs',
                    version: '1.0.0',
                    license: 'MIT',
                    files: ['config.json'],
                }),
                'pkg/config.json': '{}',
                'pkg/README.md': 'a'.repeat(70_000),
            });

            const { filesOnly, problems } = await checkPackage({ cwd });

            expect(filesOnly).to.equal(true);
            expect(problems).to.deep.equal([problem]);
        });
    });

    suite('Accepted problems', () => {
        const problem =
            'files: "src" is published, but should never be. Remove it from "files" in package.json.';

        withWorkspace.test('Notes the reason instead', async ({ cwd, writeFiles }) => {
            await writeFiles({
                ...goodPackage({ files: ['dist', 'src'] }),
                'pkg/src/index.ts': '',
                'pkg/data/a.json': '{}',
            });

            const { problems, suggestions } = await checkPackage({
                accept: [{ problem, reason: 'Source maps point to it' }],
                profile: 'esm-only',
                cwd,
                tsc,
            });

            // Every other problem still fails
            expect(problems).to.have.length(1);
            expect(problems[0]).to.include('"data" is not published');
            expect(suggestions).to.deep.equal([`accepted (Source maps point to it): ${problem}`]);
        });

        withWorkspace.test('Reports one that is not found', async ({ cwd, writeFiles }) => {
            await writeFiles(goodPackage());

            const { problems, suggestions } = await checkPackage({
                accept: [{ problem, reason: 'Source maps point to it' }],
                profile: 'esm-only',
                cwd,
                tsc,
            });

            expect(problems).to.deep.equal([
                `accept: a problem no longer reported is accepted. Remove it: ${problem}`,
            ]);
            expect(suggestions).to.deep.equal([]);
        });
    });

    withWorkspace.test('Names the entry point a problem is in', async ({ cwd, writeFiles }) => {
        await writeFiles(
            goodPackage({ exports: { '.': './dist/index.js', './missing': './dist/missing.js' } })
        );

        const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

        expect(problems).to.include(
            'attw "./missing" (node16-esm, bundler): 💀 Import failed to resolve to type declarations or JavaScript files. https://github.com/arethetypeswrong/arethetypeswrong.github.io/blob/main/docs/problems/NoResolution.md'
        );
    });

    withWorkspace.test('Lists every resolution a problem affects', async ({ cwd, writeFiles }) => {
        await writeFiles(goodPackage({ type: undefined }));

        const { problems } = await checkPackage({ cwd, tsc });

        expect(problems).to.include(
            'attw dist/index.js (node16-cjs, node16-esm): 🚭 Syntax detected in the module is incompatible with the module kind according to the package.json or file extension. This is an error in Node and may cause problems in some bundlers. https://github.com/arethetypeswrong/arethetypeswrong.github.io/blob/main/docs/problems/UnexpectedModuleSyntax.md'
        );
    });

    withWorkspace.test(
        'Reports publint errors, and its suggestions apart',
        async ({ cwd, writeFiles }) => {
            await writeFiles(
                goodPackage({ exports: { '.': './dist/missing.js' }, type: undefined })
            );

            const { problems, suggestions } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems.some(problem => /^publint error \w+:/v.test(problem))).to.equal(true);
            expect(
                suggestions.some(suggestion => /^publint suggestion \w+:/v.test(suggestion))
            ).to.equal(true);
        }
    );

    withWorkspace.test(
        "Reports publint's warnings as errors, in plain text",
        async ({ cwd, writeFiles }) => {
            // A warning without strict mode
            await writeFiles(goodPackage({ repository: { type: 'git', url: 'not a url' } }));

            const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems).to.deep.equal([
                'publint error INVALID_REPOSITORY_VALUE: pkg.repository.url is not a url which isn\'t a valid git URL. A valid git URL is usually in the form of "git+https://example.com/user/repo.git".',
            ]);
        }
    );

    suite('Published files', () => {
        withWorkspace.test(
            'Reports a top-level path that is not published',
            async ({ cwd, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'pkg/data/a.json': '{}' });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    'files: "data" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).',
                ]);
            }
        );

        withWorkspace.test('Reports paths in code-unit order', async ({ cwd, writeFiles }) => {
            await writeFiles({ ...goodPackage(), 'pkg/Zeta.txt': '', 'pkg/alpha.txt': '' });

            const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems).to.deep.equal(
                ['Zeta.txt', 'alpha.txt'].map(
                    name =>
                        `files: "${name}" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).`
                )
            );
        });

        withWorkspace.test(
            'Accepts a path known not to be published',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/data/a.json': '{}',
                    'pkg/src/index.ts': '',
                });

                const { problems } = await checkPackage({
                    notPublished: ['data'],
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Reports a path known not to be published that is',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({ files: ['dist', 'src'] }),
                    'pkg/src/index.ts': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    'files: "src" is published, but should never be. Remove it from "files" in package.json.',
                ]);
            }
        );

        withWorkspace.test(
            'Skips paths ignored by the root and the package .gitignore',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    '.gitignore': 'coverage/\n',
                    'pkg/.gitignore': 'out\n',
                    'pkg/coverage/lcov.info': '',
                    'pkg/out/a.txt': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Reports a path the package .gitignore re-includes',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    '.gitignore': '*.txt\n',
                    'pkg/.gitignore': '!keep.txt\n',
                    'pkg/keep.txt': '',
                    'pkg/skip.txt': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    'files: "keep.txt" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).',
                ]);
            }
        );

        withWorkspace.test(
            'Skips .git, for a package that is its own repository',
            async ({ cwd, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'pkg/.git/HEAD': 'ref: refs/heads/main\n' });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Skips what npm and pnpm never pack, even when files lists it',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({ files: ['dist', 'pnpm-lock.yaml', '.npmrc'] }),
                    // The package is its own repository, with the lockfile beside it
                    'pkg/pnpm-lock.yaml': '',
                    'pkg/package-lock.json': '{}',
                    'pkg/yarn.lock': '',
                    'pkg/bun.lockb': '',
                    'pkg/.npmrc': '',
                    'pkg/node_modules/dependency/package.json': '{}',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            "Doesn't publish the files of a repository that is the package",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/pnpm-lock.yaml': '',
                    'pkg/pnpm-workspace.yaml': 'minimumReleaseAge: 10080\n',
                    'pkg/.github/workflows/ci.yml': 'on: push\n',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Accepts every path never published by default',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/.gitignore': '',
                    'pkg/.npmignore': '',
                    'pkg/CHANGELOG.md': '',
                    'pkg/UPGRADING.md': '',
                    'pkg/biome.json': '{}',
                    'pkg/eslint.config.js': '',
                    'pkg/project.json': '{}',
                    'pkg/src/index.ts': '',
                    'pkg/test/index.spec.ts': '',
                    'pkg/tsconfig.json': '{}',
                    'pkg/types.d.ts': '',
                    'pkg/.github/workflows/ci.yml': 'on: push\n',
                    'pkg/pnpm-workspace.yaml': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Skips paths ignored by a .gitignore between the root and the package',
            async ({ resolve, writeFiles }) => {
                await writeFiles({
                    ...Object.fromEntries(
                        Object.entries(goodPackage()).map(([path, content]) => [
                            `group/${path}`,
                            content,
                        ])
                    ),
                    'group/.gitignore': 'out\n',
                    'group/pkg/out/a.txt': '',
                });

                const { problems } = await checkPackage({
                    cwd: resolve('group/pkg'),
                    profile: 'esm-only',
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test('Matches the case of .gitignore rules', async ({ cwd, writeFiles }) => {
            await writeFiles({
                ...goodPackage(),
                '.gitignore': 'logs\n',
                'pkg/Logs/a.txt': '',
            });

            const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems).to.deep.equal([
                'files: "Logs" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).',
            ]);
        });

        withWorkspace.test(
            'Skips a directory with nothing for Git to track',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    '.gitignore': '*.log\n',
                    // As tools write in the cache directories they make
                    'pkg/.cache/.gitignore': '*\n',
                    'pkg/.cache/a.txt': '',
                    'pkg/output/deep/a.log': '',
                    'pkg/data/deep/a.log': '',
                    'pkg/data/deep/a.txt': '',
                });
                await mkdir(resolve('pkg/empty'));

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    'files: "data" is not published. Add it to "files" in package.json, or if it should never be published, to the paths not published (--not-published).',
                ]);
            }
        );

        withWorkspace.test('Lists what is never published by default', () => {
            expect(defaultNotPublished).to.include.members([
                'src',
                'test',
                'tsconfig.json',
                '.github',
                'pnpm-workspace.yaml',
            ]);
        });
    });

    suite('Files only', () => {
        const configsPackage = (
            overrides: Record<string, unknown> = {}
        ): Record<string, string> => ({
            'pkg/package.json': JSON.stringify({
                name: 'configs-package',
                version: '1.0.0',
                type: 'module',
                license: 'MIT',
                files: ['tsconfig.base.json'],
                ...overrides,
            }),
            'pkg/tsconfig.base.json': '{}',
        });

        withWorkspace.test(
            'Checks a package without entry points as files only',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...configsPackage(),
                    'node_modules/@types/node/package.json': JSON.stringify({
                        name: '@types/node',
                        version: '24.1.0',
                    }),
                });

                expect(await checkPackage({ cwd })).to.deep.equal({
                    problems: [],
                    suggestions: [],
                    filesOnly: true,
                });
            }
        );

        withWorkspace.test(
            'Still checks the published files of a files-only package',
            async ({ cwd, writeFiles }) => {
                await writeFiles({ ...configsPackage(), 'pkg/data/a.json': '{}' });

                const { problems } = await checkPackage({ cwd });

                expect(problems).to.have.length(1);
                expect(problems[0]).to.match(/^files: "data" is not published\./v);
            }
        );

        withWorkspace.test(
            "Still checks a files-only package's dependencies against the floor it names",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...configsPackage({
                        engines: { node: '>=22' },
                        dependencies: { newer: '^1' },
                    }),
                    'node_modules/newer/package.json': JSON.stringify({
                        engines: { node: '>=24' },
                    }),
                });

                const { problems } = await checkPackage({ cwd });

                expect(problems).to.deep.equal([
                    `engines.node: ">=22" allows Node.js 22.0.0, which newer doesn't support (">=24"). Raise the floor to match.`,
                ]);
            }
        );

        withWorkspace.test(
            'Treats a published index.js as an entry point',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...configsPackage({ files: ['index.js'] }),
                    'pkg/index.js': 'export {};\n',
                });

                const { filesOnly, problems } = await checkPackage({ cwd, tsc });

                expect(filesOnly).to.equal(false);
                expect(problems).to.include(
                    'engines.node: missing. Add ">=<version>", the oldest Node.js the package supports.'
                );
            }
        );

        for (const index of ['index.json', 'index.node']) {
            withWorkspace.test(
                `Treats a published ${index} as an entry point`,
                async ({ cwd, writeFiles }) => {
                    await writeFiles({
                        ...configsPackage({ files: [index] }),
                        [`pkg/${index}`]: '{}',
                    });

                    const { filesOnly } = await checkPackage({ cwd, tsc });

                    expect(filesOnly).to.equal(false);
                }
            );
        }

        for (const field of ['bin', 'exports', 'main', 'module', 'types', 'typings']) {
            withWorkspace.test(`Treats ${field} as an entry point`, async ({ cwd, writeFiles }) => {
                await writeFiles(configsPackage({ [field]: './tsconfig.base.json' }));

                const { filesOnly } = await checkPackage({ cwd, tsc });

                expect(filesOnly).to.equal(false);
            });
        }
    });

    suite('Support floor', () => {
        withWorkspace.test('Takes the floor from any range', async ({ cwd, writeFiles }) => {
            for (const node of ['^22', '^22.13.0 || >=24', '22.x || 24.x']) {
                await writeFiles({
                    ...goodPackage({ engines: { node } }),
                    'node_modules/@types/node/package.json': JSON.stringify({
                        name: '@types/node',
                        version: '22.3.0',
                    }),
                    'node_modules/@types/node/index.d.ts': '',
                });

                expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
                    problems: [],
                });
            }
        });

        for (const node of ['*', '<24', 'lts']) {
            withWorkspace.test(
                `Reports engines.node "${node}" without a floor`,
                async ({ cwd, writeFiles }) => {
                    await writeFiles(goodPackage({ engines: { node } }));

                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                    expect(problems).to.deep.equal([
                        `engines.node: "${node}" names no floor. Use ">=<version>".`,
                    ]);
                }
            );
        }

        withWorkspace.test('Reports a missing engines.node', async ({ cwd, writeFiles }) => {
            await writeFiles(goodPackage({ engines: undefined }));

            const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems).to.deep.equal([
                'engines.node: missing. Add ">=<version>", the oldest Node.js the package supports.',
            ]);
        });

        withWorkspace.test(
            "Reports a dependency that doesn't support the floor",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { newer: '^1', older: '^1' },
                        peerDependencies: { unpinned: '^1' },
                    }),
                    'node_modules/newer/package.json': JSON.stringify({
                        engines: { node: '>=24' },
                    }),
                    'node_modules/older/package.json': JSON.stringify({
                        engines: { node: '>=20' },
                    }),
                    'node_modules/unpinned/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `engines.node: ">=22" allows Node.js 22.0.0, which newer doesn't support (">=24"). Raise the floor to match.`,
                ]);
            }
        );

        withWorkspace.test(
            'Reports a dependency that is not installed',
            async ({ cwd, writeFiles }) => {
                await writeFiles(goodPackage({ optionalDependencies: { missing: '^1' } }));

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    "engines.node: missing is not installed, so its engines can't be checked.",
                ]);
            }
        );

        withWorkspace.test(
            'Reports dependencies in code-unit order',
            async ({ cwd, writeFiles }) => {
                await writeFiles(
                    goodPackage({ optionalDependencies: { a_b: '^1', 'a-b': '^1', b: '^1' } })
                );

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    "engines.node: a-b is not installed, so its engines can't be checked.",
                    "engines.node: a_b is not installed, so its engines can't be checked.",
                    "engines.node: b is not installed, so its engines can't be checked.",
                ]);
            }
        );

        withWorkspace.test(
            'Reports @types/node newer than the floor',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'node_modules/@types/node/package.json': JSON.stringify({
                        name: '@types/node',
                        version: '24.1.0',
                        types: 'index.d.ts',
                    }),
                    'node_modules/@types/node/index.d.ts': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `@types/node: 24.1.0 is installed, but engines.node ">=22" needs @types/node 22, so source can't use a newer API.`,
                ]);
            }
        );

        withWorkspace.test(
            'Accepts @types/node matching the floor',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'node_modules/@types/node/package.json': JSON.stringify({
                        name: '@types/node',
                        version: '22.3.0',
                        types: 'index.d.ts',
                    }),
                    'node_modules/@types/node/index.d.ts': '',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            "Reports tsconfig.json extending another floor's config",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/tsconfig.json': JSON.stringify({ extends: '../configs/node-24.json' }),
                });

                const { problems } = await checkPackage({
                    floorTsconfig: './configs/node-{major}.json',
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([
                    'tsconfig.json: extends "../configs/node-24.json", but engines.node ">=22" needs "../configs/node-22.json".',
                ]);
            }
        );

        withWorkspace.test(
            "Accepts tsconfig.json extending the floor's config",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/tsconfig.json': JSON.stringify({ extends: '../configs/node-22.json' }),
                });

                const { problems } = await checkPackage({
                    floorTsconfig: './configs/node-{major}.json',
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            "Matches a package's floor config as written",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/tsconfig.json': JSON.stringify({
                        extends: '@scope/configs/node-24.json',
                    }),
                });

                const { problems } = await checkPackage({
                    floorTsconfig: '@scope/configs/node-{major}.json',
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([
                    'tsconfig.json: extends "@scope/configs/node-24.json", but engines.node ">=22" needs "@scope/configs/node-22.json".',
                ]);
            }
        );

        withWorkspace.test(
            "Accepts tsconfig.json extending a package's floor config",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/tsconfig.json': JSON.stringify({
                        extends: '@scope/configs/node-22.json',
                    }),
                });

                const { problems } = await checkPackage({
                    floorTsconfig: '@scope/configs/node-{major}.json',
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Matches a package specifier with ./ inside it as written',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/tsconfig.json': JSON.stringify({
                        extends: '@scope/configs/./node-22.json',
                    }),
                });

                const { problems } = await checkPackage({
                    floorTsconfig: '@scope/configs/./node-{major}.json',
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test('Reports a missing tsconfig.json', async ({ cwd, writeFiles }) => {
            await writeFiles(goodPackage());

            const { problems } = await checkPackage({
                floorTsconfig: './configs/node-{major}.json',
                profile: 'esm-only',
                cwd,
                tsc,
            });

            expect(problems).to.deep.equal([
                'tsconfig.json: extends nothing, but engines.node ">=22" needs "../configs/node-22.json".',
            ]);
        });
    });

    suite('Peer ranges', () => {
        withWorkspace.test(
            'Reports peers and dependencies in code-unit order',
            async ({ cwd, writeFiles }) => {
                const plugin = JSON.stringify({
                    peerDependencies: { 'z-host': '^1', 'a-host': '^1' },
                });
                await writeFiles({
                    ...goodPackage({
                        dependencies: { 'z-plugin': '^1', 'a-plugin': '^1' },
                        peerDependencies: { 'z-host': '>=1', 'a-host': '>=1' },
                    }),
                    'node_modules/z-plugin/package.json': plugin,
                    'node_modules/a-plugin/package.json': plugin,
                    'node_modules/z-host/package.json': JSON.stringify({}),
                    'node_modules/a-host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal(
                    [
                        { host: 'a-host', dependency: 'a-plugin' },
                        { host: 'a-host', dependency: 'z-plugin' },
                        { host: 'z-host', dependency: 'a-plugin' },
                        { host: 'z-host', dependency: 'z-plugin' },
                    ].map(
                        ({ host, dependency }) =>
                            `peerDependencies: ${host} is ">=1", which allows versions outside ${dependency}'s "^1". Narrow it to fit.`
                    )
                );
            }
        );

        withWorkspace.test(
            'Reports a peer range wider than a dependency allows',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        peerDependencies: { host: '>=1.2.0' },
                    }),
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: '^1.2.0 || ^2.0.0' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `peerDependencies: host is ">=1.2.0", which allows versions outside plugin's "^1.2.0 || ^2.0.0". Narrow it to fit.`,
                ]);
            }
        );

        suite('peerDependencyRules.allowedVersions', () => {
            const outsidePlugin = (rules: string): Record<string, string> => ({
                ...goodPackage({
                    dependencies: { plugin: '^1' },
                    peerDependencies: { host: '^1 || ^2' },
                }),
                'pnpm-workspace.yaml': `packages:\n  - pkg\npeerDependencyRules:\n  allowedVersions:\n${rules}`,
                'node_modules/plugin/package.json': JSON.stringify({
                    peerDependencies: { host: '^1' },
                }),
                'node_modules/host/package.json': JSON.stringify({}),
            });

            withWorkspace.test(
                "Notes a range settled by the dependency's allowed versions",
                async ({ cwd, writeFiles }) => {
                    await writeFiles(outsidePlugin("    plugin>host: '2'\n"));

                    expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.equal({
                        problems: [],
                        suggestions: [
                            `peerDependencies: host is "^1 || ^2", outside plugin's "^1", but peerDependencyRules.allowedVersions allows "plugin>host": "2".`,
                        ],
                        filesOnly: false,
                    });
                }
            );

            withWorkspace.test(
                'Reports a range the allowed versions only partly cover',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(outsidePlugin("    plugin>host: '2.0'\n"));

                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`,
                    ]);
                }
            );

            withWorkspace.test(
                'Ignores allowed versions not scoped to the dependency',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(outsidePlugin("    host: '2'\n    other>host: '2'\n"));

                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`,
                    ]);
                }
            );
        });

        suite('A :peer override', () => {
            const outsidePlugin = (overrides: string): Record<string, string> => ({
                ...goodPackage({
                    dependencies: { plugin: '^1' },
                    peerDependencies: { host: '^1 || ^2' },
                }),
                'pnpm-workspace.yaml': `packages:\n  - pkg\noverrides:\n${overrides}`,
                'node_modules/plugin/package.json': JSON.stringify({
                    peerDependencies: { host: '^1' },
                }),
                'node_modules/host/package.json': JSON.stringify({}),
            });

            withWorkspace.test(
                "Notes a range settled by the override of the dependency's peer",
                async ({ cwd, writeFiles }) => {
                    await writeFiles(outsidePlugin("  plugin>host:peer: '^1 || ^2'\n"));

                    expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.equal({
                        problems: [],
                        suggestions: [
                            `peerDependencies: host is "^1 || ^2", outside plugin's "^1", but overrides replaces it with "plugin>host:peer": "^1 || ^2".`,
                        ],
                        filesOnly: false,
                    });
                }
            );

            withWorkspace.test(
                'Reports a range outside the override, which replaces the declared range',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(outsidePlugin("  plugin>host:peer: '2'\n"));

                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`,
                    ]);
                }
            );

            withWorkspace.test('Notes a peer the override removes', async ({ cwd, writeFiles }) => {
                await writeFiles(outsidePlugin("  plugin>host:peer: '-'\n"));

                const { problems, suggestions } = await checkPackage({
                    profile: 'esm-only',
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
                expect(suggestions).to.deep.equal([
                    `peerDependencies: host is "^1 || ^2", outside plugin's "^1", but overrides removes it with "plugin>host:peer": "-".`,
                ]);
            });

            withWorkspace.test(
                'Adds the allowed versions to the override',
                async ({ cwd, writeFiles }) => {
                    await writeFiles({
                        ...outsidePlugin("  plugin>host:peer: '^1'\n"),
                        'pnpm-workspace.yaml':
                            "packages:\n  - pkg\noverrides:\n  plugin>host:peer: '^1'\npeerDependencyRules:\n  allowedVersions:\n    plugin>host: '2'\n",
                    });

                    const { problems, suggestions } = await checkPackage({
                        profile: 'esm-only',
                        cwd,
                        tsc,
                    });

                    expect(problems).to.deep.equal([]);
                    expect(suggestions).to.deep.equal([
                        `peerDependencies: host is "^1 || ^2", outside plugin's "^1", but overrides replaces it with "plugin>host:peer": "^1" and peerDependencyRules.allowedVersions allows "plugin>host": "2".`,
                    ]);
                }
            );

            withWorkspace.test(
                'Ignores overrides not scoped to the peer of the dependency',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(
                        outsidePlugin(
                            "  host:peer: '^1 || ^2'\n  other>host:peer: '^1 || ^2'\n  plugin>host: '^1 || ^2'\n"
                        )
                    );

                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`,
                    ]);
                }
            );
        });

        suite('A workspace dependency', () => {
            const workspacePlugin = (
                theirRange: string,
                hostVersion: string | null
            ): Record<string, string> => ({
                ...goodPackage({
                    dependencies: { plugin: '^1' },
                    peerDependencies: { host: '^1.2.0' },
                }),
                'plugin/package.json': JSON.stringify({
                    name: 'plugin',
                    peerDependencies: { host: theirRange },
                }),
                'node_modules/host/package.json': JSON.stringify({ version: '9.0.0' }),
                ...(hostVersion !== null && {
                    'plugin/node_modules/host/package.json': JSON.stringify({
                        version: hostVersion,
                    }),
                }),
            });
            // Linked as pnpm links a workspace package, so its peer resolves from beside its source
            const withPlugin = withWorkspace.beforeEach(async ({ resolve }) => {
                await mkdir(resolve('node_modules'), { recursive: true });
                await symlink(resolve('plugin'), resolve('node_modules/plugin'), 'dir');
            });

            withPlugin.test(
                'Reads a workspace: range with a version as that version',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(workspacePlugin('workspace:^1.2.0', null));
                    expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
                        problems: [],
                    });

                    await writeFiles(workspacePlugin('workspace:^1.3.0', null));
                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });
                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1.2.0", which allows versions outside plugin's "^1.3.0". Narrow it to fit.`,
                    ]);
                }
            );

            withPlugin.test(
                'Reads workspace:^, workspace:~ and workspace:* from the version of the peer installed beside it',
                async ({ cwd, writeFiles }) => {
                    await writeFiles(workspacePlugin('workspace:^', '1.2.0'));
                    expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
                        problems: [],
                    });

                    const problems: string[] = [];
                    for (const range of ['workspace:^', 'workspace:~', 'workspace:*']) {
                        await writeFiles(workspacePlugin(range, '1.4.0'));
                        const result = await checkPackage({ profile: 'esm-only', cwd, tsc });
                        problems.push(...result.problems);
                    }
                    expect(problems).to.deep.equal([
                        `peerDependencies: host is "^1.2.0", which allows versions outside plugin's "^1.4.0". Narrow it to fit.`,
                        `peerDependencies: host is "^1.2.0", which allows versions outside plugin's "~1.4.0". Narrow it to fit.`,
                        `peerDependencies: host is "^1.2.0", which allows versions outside plugin's "1.4.0". Narrow it to fit.`,
                    ]);
                }
            );

            withPlugin.test(
                "Reports a bare workspace: range whose peer isn't installed with a version",
                async ({ cwd, resolve, writeFiles }) => {
                    const unresolved = `peerDependencies: plugin peers host at "workspace:^", but host is not installed beside it with a version, so the range it publishes can't be resolved.`;

                    await writeFiles({
                        ...workspacePlugin('workspace:^', null),
                        'plugin/node_modules/host/package.json': '{}',
                    });
                    expect(await checkPackage({ profile: 'esm-only', cwd, tsc })).to.deep.include({
                        problems: [unresolved],
                    });

                    await rm(resolve('plugin/node_modules'), { recursive: true });
                    await rm(resolve('node_modules/host'), { recursive: true });
                    const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });
                    expect(problems).to.include(unresolved);
                }
            );
        });

        withWorkspace.test(
            "Reports a dependency's peer that is not a version range",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        peerDependencies: { host: '^1' },
                    }),
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: 'npm:other-host@^1' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `peerDependencies: plugin peers host at "npm:other-host@^1", which is not a version range, so "^1" can't be checked against it.`,
                ]);
            }
        );

        withWorkspace.test(
            "Checks peers against each other's peer ranges",
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        peerDependencies: { framework: '^1', host: '^1 || ^2' },
                    }),
                    'node_modules/framework/package.json': JSON.stringify({
                        peerDependencies: { host: '^2' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `peerDependencies: host is "^1 || ^2", which allows versions outside framework's "^2". Narrow it to fit.`,
                ]);
            }
        );

        withWorkspace.test(
            'Finds no problems in peer ranges inside every dependency range',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        optionalDependencies: { unrelated: '^1' },
                        peerDependencies: { framework: '^1', host: '^1.3.0 || ^2.1.0' },
                    }),
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: '^1.2.0 || ^2.0.0' },
                    }),
                    'node_modules/framework/package.json': JSON.stringify({
                        peerDependencies: { host: '*' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                    'node_modules/unrelated/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Reads the ranges the package is published with',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        peerDependencies: { host: 'catalog:' },
                    }),
                    'pnpm-workspace.yaml': "packages:\n  - pkg\ncatalog:\n  host: '^1.2.0'\n",
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: '^1' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Reports a peer that is not a version range',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({ peerDependencies: { host: 'latest' } }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    `peerDependencies: host is "latest", which is not a version range, so it can't be checked against its dependencies' ranges.`,
                ]);
            }
        );

        withWorkspace.test(
            'Reports a dependency that is not installed',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { missing: '^1' },
                        peerDependencies: { host: '^1' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    "engines.node: missing is not installed, so its engines can't be checked.",
                    "peerDependencies: missing is not installed, so its peer ranges can't be checked.",
                ]);
            }
        );
    });

    suite('Declarations', () => {
        withWorkspace.test(
            'Reports an error in a published declaration',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/dist/index.d.ts': 'export declare const answer: Missing;\n',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.have.length(1);
                expect(problems[0]).to.match(
                    /^tsc \(skipLibCheck: false\): dist\/index\.d\.ts\(1,30\): error TS2304/v
                );
            }
        );

        withWorkspace.test(
            'Reports errors about the check itself, and runs an older tsc without --ignoreConfig',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const oldTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 5.9.3"; exit 0; fi',
                        'echo "error TS5023: Unknown compiler option \'$1\'."',
                        'exit 1',
                    ].join('\n')
                );

                const { problems } = await checkPackage({ cwd, profile: 'esm-only', tsc: oldTsc });

                expect(problems).to.deep.equal([
                    "tsc (skipLibCheck: false): error TS5023: Unknown compiler option '--noEmit'.",
                ]);
            }
        );

        withWorkspace.test(
            'Reports more errors than the default buffer holds',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const failingTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi',
                        'head -c 1200000 /dev/zero | tr "\\0" " "',
                        'echo',
                        'echo "error TS0: the last"',
                        'exit 1',
                    ].join('\n')
                );

                const { problems } = await checkPackage({
                    cwd,
                    profile: 'esm-only',
                    tsc: failingTsc,
                });

                expect(problems).to.deep.equal(['tsc (skipLibCheck: false): error TS0: the last']);
            }
        );

        for (const version of ['6.0.0', '10.1.2']) {
            withWorkspace.test(
                `Runs tsc ${version} with --ignoreConfig`,
                async ({ cwd, writeFiles, writeScript }) => {
                    await writeFiles(goodPackage());
                    const newTsc = await writeScript(
                        'bin/tsc',
                        [
                            '#!/bin/sh',
                            `if [ "$1" = "--version" ]; then echo "Version ${version}"; exit 0; fi`,
                            'echo "error TS0: $1"',
                            'exit 1',
                        ].join('\n')
                    );

                    const { problems } = await checkPackage({
                        cwd,
                        profile: 'esm-only',
                        tsc: newTsc,
                    });

                    expect(problems).to.deep.equal([
                        'tsc (skipLibCheck: false): error TS0: --ignoreConfig',
                    ]);
                }
            );
        }

        withWorkspace.test(
            'Checks as a strict consumer, with only Node.js types when they are installed',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const echoTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi',
                        'echo "error TS0: $*"',
                        'exit 1',
                    ].join('\n')
                );
                const flags =
                    '--ignoreConfig --noEmit --pretty false --strict --skipLibCheck false --module nodenext --target esnext --lib esnext,dom';

                expect(
                    await checkPackage({ cwd, profile: 'esm-only', tsc: echoTsc })
                ).to.deep.include({
                    problems: [`tsc (skipLibCheck: false): error TS0: ${flags} dist/index.d.ts`],
                });

                await writeFiles({
                    'node_modules/@types/node/package.json': JSON.stringify({
                        name: '@types/node',
                        version: '22.3.0',
                    }),
                });

                expect(
                    await checkPackage({ cwd, profile: 'esm-only', tsc: echoTsc })
                ).to.deep.include({
                    problems: [
                        `tsc (skipLibCheck: false): error TS0: ${flags} --types node dist/index.d.ts`,
                    ],
                });
            }
        );

        withWorkspace.test(
            'Checks .d.mts and .d.cts declarations, and not declaration maps',
            async ({ cwd, writeFiles }) => {
                await writeFiles({
                    ...goodPackage(),
                    'pkg/dist/index.d.ts.map': '{}',
                    'pkg/dist/other.d.cts': 'export declare const other: Missing;\n',
                    'pkg/dist/other.d.mts': 'export declare const other: Missing;\n',
                });

                const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

                expect(problems).to.deep.equal([
                    "tsc (skipLibCheck: false): dist/other.d.cts(1,29): error TS2304: Cannot find name 'Missing'.",
                    "tsc (skipLibCheck: false): dist/other.d.mts(1,29): error TS2304: Cannot find name 'Missing'.",
                ]);
            }
        );

        withWorkspace.test(
            'Finds the nearest installed tsc',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                await writeScript('node_modules/.bin/tsc', `#!/bin/sh\nexec "${tsc}" "$@"\n`);

                const { problems } = await checkPackage({ cwd, profile: 'esm-only' });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            'Throws without a tsc to check declarations with',
            async ({ cwd, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(checkPackage({ cwd, profile: 'esm-only' })).to.be.rejectedWith(
                    CheckPackageTscError,
                    'no tsc is installed'
                );
            }
        );
    });

    suite('Declarations failures', () => {
        withWorkspace.test(
            'Throws for a tsc that is not at the path given',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(
                    checkPackage({ cwd, profile: 'esm-only', tsc: resolve('missing/tsc') })
                )
                    .to.be.rejectedWith(CheckPackageTscError, 'ENOENT')
                    .and.eventually.have.property('name', 'CheckPackageTscError');
            }
        );

        withWorkspace.test(
            'Throws for a tsc that fails without reporting errors',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const crashingTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi',
                        'echo "out of memory" >&2',
                        'exit 134',
                    ].join('\n')
                );

                const thrown: unknown = await expect(
                    checkPackage({ cwd, profile: 'esm-only', tsc: crashingTsc })
                ).to.be.rejectedWith(CheckPackageTscError);

                expect(thrown)
                    .to.have.property('message')
                    .that.matches(/^tsc failed \(exit code 134\) without reporting errors, with /v)
                    .and.satisfies((message: string) =>
                        message.endsWith(`with ${crashingTsc}: out of memory`)
                    )
                    // Its command line lists every declaration
                    .and.does.not.include('index.d.ts');
                expect(thrown).to.have.property('cause').that.has.property('code', 134);
            }
        );

        withWorkspace.test(
            'Throws for a tsc killed by a signal',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const killedTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi',
                        'echo "error TS0: partial"',
                        'kill -KILL $$',
                    ].join('\n')
                );

                await expect(checkPackage({ cwd, profile: 'esm-only', tsc: killedTsc }))
                    .to.be.rejectedWith(CheckPackageTscError, 'signal SIGKILL')
                    // Nothing on stderr to add
                    .and.eventually.have.property('message')
                    .that.satisfies((message: string) => message.endsWith(`with ${killedTsc}`));
            }
        );

        withWorkspace.test(
            'Throws for a tsc that prints only blank lines',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                const blankTsc = await writeScript(
                    'bin/tsc',
                    [
                        '#!/bin/sh',
                        'if [ "$1" = "--version" ]; then echo "Version 6.0.0"; exit 0; fi',
                        'echo "  "',
                        'exit 2',
                    ].join('\n')
                );

                await expect(
                    checkPackage({ cwd, profile: 'esm-only', tsc: blankTsc })
                ).to.be.rejectedWith(CheckPackageTscError, 'exit code 2');
            }
        );

        withWorkspace.test(
            'Throws for a tsc whose version is unreadable',
            async ({ cwd, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                // A version, but not where tsc prints it
                const oddTsc = await writeScript(
                    'bin/tsc',
                    '#!/bin/sh\necho "nonsense, Version 6.0.0"\n'
                );

                await expect(checkPackage({ cwd, profile: 'esm-only', tsc: oddTsc }))
                    .to.be.rejectedWith(CheckPackageTscError)
                    .and.eventually.have.property(
                        'message',
                        `Can't tell the version of ${oddTsc}: tsc --version printed "nonsense, Version 6.0.0".`
                    );
            }
        );
    });

    suite('Package directory', () => {
        withWorkspace.test('Throws for a missing directory', async ({ resolve }) => {
            await expect(checkPackage({ cwd: resolve('missing'), tsc }))
                .to.be.rejectedWith(
                    CheckPackageDirectoryError,
                    `Directory not found: ${resolve('missing')}`
                )
                .and.eventually.include({ name: 'CheckPackageDirectoryError' })
                .and.have.nested.property('cause.cause.code', 'ENOENT');
        });

        withWorkspace.test(
            'Throws for a directory under a file',
            async ({ resolve, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(
                    checkPackage({ cwd: resolve('pkg/package.json/inner'), tsc })
                ).to.be.rejectedWith(CheckPackageDirectoryError);
            }
        );

        withWorkspace.test(
            'Throws without a package.json',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());
                await rm(resolve('pkg/package.json'));

                await expect(checkPackage({ cwd, tsc }))
                    .to.be.rejectedWith(CheckPackageDirectoryError, `No package.json in ${cwd}`)
                    .and.eventually.have.property('cause')
                    .that.has.property('code', 'ENOENT');
            }
        );

        withWorkspace.test(
            'Throws for a package.json that is not JSON',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'pkg/package.json': '{ "name": ' });

                const thrown: unknown = await expect(checkPackage({ cwd, tsc })).to.be.rejectedWith(
                    CheckPackageDirectoryError
                );
                expect(thrown)
                    .to.have.property('message')
                    .that.matches(/^\S+ is not valid JSON: /v)
                    .and.contains(resolve('pkg/package.json'));
                expect(thrown).to.have.property('cause').that.is.an.instanceOf(SyntaxError);
            }
        );

        for (const json of ['null', '[]', '"pkg"']) {
            withWorkspace.test(
                `Throws for a package.json of ${json}`,
                async ({ cwd, resolve, writeFiles }) => {
                    await writeFiles({ ...goodPackage(), 'pkg/package.json': json });

                    await expect(checkPackage({ cwd, tsc })).to.be.rejectedWith(
                        CheckPackageDirectoryError,
                        `${resolve('pkg/package.json')} is not a JSON object`
                    );
                }
            );
        }

        withWorkspace.test(
            "Leaves an error finding the directory that isn't a missing one as it is",
            async ({ resolve }) => {
                // A link to itself, which `stat` can't follow, whatever the user's permissions
                await symlink('loop', resolve('loop'));

                const thrown: unknown = await expect(
                    checkPackage({ cwd: resolve('loop'), tsc })
                ).to.be.rejectedWith(Error);
                expect(thrown).to.not.be.an.instanceOf(CheckPackageError);
                expect(thrown).to.have.property('code', 'ELOOP');
            }
        );

        withWorkspace.test(
            'Leaves other file system errors as they are',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());
                await rm(resolve('pkg/package.json'));
                await mkdir(resolve('pkg/package.json'));

                const thrown: unknown = await expect(checkPackage({ cwd, tsc })).to.be.rejectedWith(
                    Error
                );
                expect(thrown).to.not.be.an.instanceOf(CheckPackageError);
                expect(thrown).to.have.property('code', 'EISDIR');
            }
        );
    });

    suite('Root and package manager', () => {
        withWorkspace.test('Takes the root as a URL', async ({ cwd, resolve, writeFiles }) => {
            await writeFiles(goodPackage());

            const { problems } = await checkPackage({
                profile: 'esm-only',
                root: pathToFileURL(resolve('.')),
                cwd,
                tsc,
            });

            expect(problems).to.deep.equal([]);
        });

        withWorkspace.test('Throws without a lockfile', async ({ cwd, resolve, writeFiles }) => {
            await writeFiles(goodPackage());
            await rm(resolve('pnpm-lock.yaml'));

            await expect(checkPackage({ cwd, tsc }))
                .to.be.rejectedWith(CheckPackageRootError, 'No lockfile found')
                .and.eventually.have.property('name', 'CheckPackageRootError');
        });

        withWorkspace.test(
            'Throws for a package outside the root',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(checkPackage({ root: resolve('other'), cwd, tsc })).to.be.rejectedWith(
                    CheckPackageRootError,
                    'is not inside the workspace root'
                );
            }
        );

        withWorkspace.test(
            'Throws for a root inside the package',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(
                    checkPackage({ root: resolve('pkg/dist'), cwd, tsc })
                ).to.be.rejectedWith(
                    CheckPackageRootError,
                    `${cwd} is not inside the workspace root ${resolve('pkg/dist')}.`
                );
            }
        );

        withWorkspace.test(
            'Accepts a package in a directory whose name starts with ..',
            async ({ resolve, writeFiles }) => {
                const files = Object.fromEntries(
                    Object.entries(goodPackage()).map(([path, content]) => [
                        path.replace(/^pkg\//v, '..pkg/'),
                        content,
                    ])
                );
                await writeFiles(files);

                const { problems } = await checkPackage({
                    profile: 'esm-only',
                    root: resolve('.'),
                    cwd: resolve('..pkg'),
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test(
            "Throws when the lockfile doesn't tell the package manager",
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'yarn.lock': '' });
                await rm(resolve('pnpm-lock.yaml'));

                await expect(checkPackage({ root: resolve('.'), cwd, tsc })).to.be.rejectedWith(
                    CheckPackageRootError,
                    `Can't tell which package manager to pack with from ${resolve('.')}. Pass --pack-with (npm or pnpm).`
                );
            }
        );

        withWorkspace.test(
            "Throws for a root given that doesn't tell the package manager",
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles(goodPackage());

                await expect(checkPackage({ root: resolve('pkg'), cwd, tsc })).to.be.rejectedWith(
                    CheckPackageRootError,
                    'Pass --pack-with'
                );
            }
        );

        withWorkspace.test(
            'Packs with the package manager given',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'yarn.lock': '' });
                await rm(resolve('pnpm-lock.yaml'));

                const { problems } = await checkPackage({
                    packWith: 'pnpm',
                    profile: 'esm-only',
                    root: resolve('.'),
                    cwd,
                    tsc,
                });

                expect(problems).to.deep.equal([]);
            }
        );

        withWorkspace.test('Packs whatever a script prints', async ({ cwd, writeFiles }) => {
            await writeFiles(
                goodPackage({
                    scripts: {
                        // More than the 1 MiB that `execFile` keeps by default
                        prepack: 'echo "built in 12ms"; head -c 1200000 /dev/zero | tr "\\0" a',
                    },
                })
            );

            const { problems } = await checkPackage({ profile: 'esm-only', cwd, tsc });

            expect(problems).to.deep.equal([]);
        });

        withWorkspace.test('Says what a failing script printed', async ({ cwd, writeFiles }) => {
            await writeFiles(
                goodPackage({
                    scripts: { prepack: 'echo "a.ts: error"; echo "broken" >&2; exit 3' },
                })
            );

            const thrown: unknown = await expect(checkPackage({ cwd, tsc })).to.be.rejectedWith(
                CheckPackagePackError
            );
            expect(thrown)
                .to.have.property('message')
                .that.includes('a.ts: error')
                .and.includes('broken');
        });

        withWorkspace.test(
            'Throws when no tarball is written',
            async ({ cwd, resolve, writeFiles, writeScript }) => {
                await writeFiles(goodPackage());
                await writeScript('bin/pnpm', '#!/bin/sh\nexit 0\n');

                await expect(
                    withEnv(
                        // eslint-disable-next-line n/no-process-env -- The stand-in for pnpm goes first
                        { PATH: `${resolve('bin')}:${process.env.PATH ?? ''}` },
                        async () => checkPackage({ cwd, tsc })
                    )
                ).to.be.rejectedWith(CheckPackagePackError, `pnpm pack wrote no tarball in ${cwd}`);
            }
        );

        withWorkspace.test('Throws when packing fails', async ({ cwd, writeFiles }) => {
            await writeFiles(goodPackage({ scripts: { prepack: 'exit 3' } }));

            const thrown: unknown = await expect(checkPackage({ cwd, tsc })).to.be.rejectedWith(
                CheckPackagePackError,
                `pnpm pack failed (exit code 1) in ${cwd}: `
            );
            expect(thrown).to.include({ name: 'CheckPackagePackError' });
            expect(thrown).to.have.property('message').that.does.not.match(/\s$/v);
            expect(thrown).to.have.property('cause').that.has.property('code', 1);
        });

        withWorkspace.test(
            'Throws when the package manager is not installed',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'empty/.keep': '' });

                await expect(
                    withEnv({ PATH: resolve('empty') }, async () => checkPackage({ cwd, tsc }))
                )
                    .to.be.rejectedWith(CheckPackagePackError)
                    .and.eventually.have.property('message', `pnpm pack failed (ENOENT) in ${cwd}`);
            }
        );

        for (const lockfile of ['package-lock.json', 'npm-shrinkwrap.json']) {
            withWorkspace.test(
                `Packs with npm for ${lockfile}`,
                async ({ cwd, resolve, writeFiles, writeScript }) => {
                    await writeFiles({ ...goodPackage(), [lockfile]: '{}' });
                    await rm(resolve('pnpm-lock.yaml'));
                    await writeScript('bin/npm', npmStandIn);

                    const { problems } = await withEnv(
                        // eslint-disable-next-line n/no-process-env -- The stand-in for npm goes first
                        { PATH: `${resolve('bin')}:${process.env.PATH ?? ''}` },
                        async () => checkPackage({ profile: 'esm-only', cwd, tsc })
                    );

                    expect(problems).to.deep.equal([]);
                }
            );
        }

        withWorkspace.test(
            "Ignores pnpm's allowed peer versions when packing with npm",
            async ({ cwd, resolve, writeFiles, writeScript }) => {
                await writeFiles({
                    ...goodPackage({
                        dependencies: { plugin: '^1' },
                        peerDependencies: { host: '^1 || ^2' },
                    }),
                    'package-lock.json': '{}',
                    'pnpm-workspace.yaml':
                        "packages:\n  - pkg\npeerDependencyRules:\n  allowedVersions:\n    plugin>host: '2'\n",
                    'node_modules/plugin/package.json': JSON.stringify({
                        peerDependencies: { host: '^1' },
                    }),
                    'node_modules/host/package.json': JSON.stringify({}),
                });
                await rm(resolve('pnpm-lock.yaml'));
                await writeScript('bin/npm', npmStandIn);

                const { problems } = await withEnv(
                    // eslint-disable-next-line n/no-process-env -- The stand-in for npm goes first
                    { PATH: `${resolve('bin')}:${process.env.PATH ?? ''}` },
                    async () => checkPackage({ profile: 'esm-only', cwd, tsc })
                );

                expect(problems).to.deep.equal([
                    `peerDependencies: host is "^1 || ^2", which allows versions outside plugin's "^1". Narrow it to fit.`,
                ]);
            }
        );

        withWorkspace.test(
            'Removes the tarball once checked, or when packing fails',
            async ({ cwd, resolve, writeFiles }) => {
                await writeFiles({ ...goodPackage(), 'tmp/.keep': '' });

                await withEnv({ TMPDIR: resolve('tmp') }, async () =>
                    checkPackage({ profile: 'esm-only', cwd, tsc })
                );
                expect(await readdir(resolve('tmp'))).to.deep.equal(['.keep']);

                await writeFiles(goodPackage({ scripts: { prepack: 'exit 3' } }));
                await expect(
                    withEnv({ TMPDIR: resolve('tmp') }, async () => checkPackage({ cwd, tsc }))
                ).to.be.rejectedWith(CheckPackagePackError);
                expect(await readdir(resolve('tmp'))).to.deep.equal(['.keep']);
            }
        );

        withWorkspace.test(
            'Every error is a CheckPackageError',
            async ({ resolve, writeFiles }) => {
                await writeFiles({ 'other/package.json': '{}' });

                await expect(
                    checkPackage({ cwd: resolve('other'), root: resolve('pkg') })
                ).to.be.rejectedWith(CheckPackageError);
            }
        );
    });
});
