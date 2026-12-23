import type { TargetConfiguration } from '@nx/devkit';
import type { Input, NamedInputName, ResolvedOptions, TargetName } from './options.js';

const nodeVersion: Input = { runtime: 'node --version' };

const declarationExtensions = ['d.ts', 'd.mts', 'd.cts'];
const builtExtensions = ['js', 'mjs', 'cjs', ...declarationExtensions, 'wasm'];

/**
 * Quotes an argument for the shell, unless it is plain.
 *
 * @param argument - argument of a command
 * @returns the argument, safe to put in a command
 */
const quote = (argument: string): string => {
    if (/^[\w%+,\-.\/:=@\{\}]+$/v.test(argument)) {
        return argument;
    }
    const escaped = argument.replaceAll("'", String.raw`'\''`);
    return `'${escaped}'`;
};

// Nx's tokens, replaced in commands, inputs and outputs per project
const projectName = '{projectName}';
const workspaceRoot = '{workspaceRoot}';
// nx:run-commands' token for the target's arguments, replaced when the task runs
const forwardedArgs = '{args}';

// The shell expands it, so a workspace can run another `tsc`
// eslint-disable-next-line no-template-curly-in-string -- Not a template: the shell's syntax
const tsc = '${TSC:-tsc}';

/**
 * Mocha's timeout for a test or hook, in milliseconds: `MOCHA_TIMEOUT` where it is set, as on a shared CI runner
 * where a test's time says nothing about the test, so the timeout should only catch one that hangs.
 *
 * @param milliseconds - the timeout otherwise
 * @returns the argument, which the shell expands
 */
const mochaTimeout = (milliseconds: number): string => `\${MOCHA_TIMEOUT:-${milliseconds}}`;
// Mocha's own default for unit tests; integration tests start processes
const unitTimeout = 2000;
const integrationTimeout = 10_000;
// A result under one timeout isn't one under another
const mochaTimeoutInput: Input = { env: 'MOCHA_TIMEOUT' };

/**
 * The named inputs the targets use.
 *
 * @param options - resolved options
 * @returns each named input
 */
export const namedInputs = (options: ResolvedOptions): Record<NamedInputName, Input[]> => {
    // What a package has at its root for others to load
    const rootFiles = [
        '{projectRoot}/executors.json',
        '{projectRoot}/generators.json',
        '{projectRoot}/*.{js,cjs,mjs}',
        '{projectRoot}/*.d.{ts,cts,mts}',
        // A schema a package exports for dependents to load, e.g. with `import.meta.resolve`
        '{projectRoot}/*.sql',
        '{projectRoot}/data/**/*',
        '{projectRoot}/out/**/*',
    ];
    const own: Record<NamedInputName, Input[]> = {
        // A dependency's lint config changes nothing for a dependent
        'dependency-files': [...rootFiles, '!{projectRoot}/eslint.config.js'],
        // Lists the files again rather than naming `dependency-files`: Nx applies a `!` to every input the project has in
        // the same target, so that would take the lint config out of `eslint-input` too
        'package-files': [
            '{projectRoot}/package.json',
            ...rootFiles,
            ...options.namedInputs['dependency-files'],
        ],
        'eslint-input': ['{projectRoot}/eslint.config.js'],
        'ts-source': [
            nodeVersion,
            ...options.inputs.configs,
            ...options.inputs.tools,
            '{projectRoot}/package.json',
            '{projectRoot}/tsconfig.json',
            '{projectRoot}/src/**/*',
            // Otherwise Nx hashes every external dependency into every task
            { externalDependencies: [] },
        ],
        'dependency-builds': [
            // Written by `sync-injected`: the fields of a dependency's package.json that can affect a dependent
            { dependentTasksOutputFiles: '**/package-surface.json', transitive: true },
            ...builtExtensions.map(extension => ({
                dependentTasksOutputFiles: `**/dist/**/*.${extension}`,
                transitive: true,
            })),
        ],
        'test-source': [
            'ts-source',
            '{projectRoot}/test/**/*',
            'package-files',
            'dependency-builds',
        ],
    };
    return Object.fromEntries(
        Object.entries(own).map(([name, inputs]) => [
            name,
            [...inputs, ...options.namedInputs[name as NamedInputName]],
        ])
    ) as Record<NamedInputName, Input[]>;
};

const runCommands = (
    commands: string[],
    options: Record<string, unknown> = {}
): Pick<TargetConfiguration, 'executor' | 'options'> => ({
    executor: 'nx:run-commands',
    options: { commands, ...options, color: true, cwd: '{projectRoot}' },
});

const scriptFiles = {
    'biome-format': 'biome-format.sh',
    'check-dist': 'check-dist.sh',
    'clean-dist': 'clean-dist.sh',
    'coverage-report': 'coverage-report.sh',
    'portable-coverage': 'portable-coverage.mjs',
    'swc-compile': 'swc-compile.sh',
    'sync-injected': 'sync-injected.mjs',
} as const;

/**
 * How each target runs, without when: the lifecycle's `dependsOn` is nx-lifecycle's to add.
 *
 * @param options - resolved options
 * @returns each target's configuration, by the target's own name
 */
export const targetConfigurations = (
    options: ResolvedOptions
): Record<TargetName, TargetConfiguration> => {
    const { checkPackage, configs, coverage, scripts } = options;
    const script = (name: keyof typeof scriptFiles): string =>
        scripts === undefined ? `leyman-${name}` : `${scripts}/${scriptFiles[name]}`;
    /**
     * A test target. Node.js writes the coverage of every process it starts, for `coverage-report` to check that of
     * all of them together. Running under `c8` would write the same files, and then build a report from them.
     *
     * The coverage is stored with the workspace root replaced by a placeholder, since the task hash doesn't
     * include the workspace's path: a result cached elsewhere then still matches the files here, once
     * `coverage-report` restores the root.
     *
     * Nx replaces `{args}` with the target's `args` option and the arguments passed on the command line, and
     * appends them nowhere else, so they reach the runner rather than the coverage store after it
     * (https://github.com/nrwl/nx/blob/19a9e5f4e525b517faa4b1ab086781c9d158957d/packages/nx/src/executors/run-commands/run-commands.impl.ts#L329-L354).
     *
     * @param kind - `unit` or `integration`, the directory of the tests and of their coverage
     * @param command - the runner's command
     * @param inputs - what else the command reads
     * @returns the target, cached by the tests and builds it runs, and by those inputs
     */
    const testTarget = (
        kind: string,
        command: string,
        inputs: readonly Input[] = []
    ): TargetConfiguration => {
        const directory = `$NX_WORKSPACE_ROOT/.coverage/project/${projectName}/tmp/${kind}`;
        return {
            ...runCommands(
                [
                    `rm -rf ${directory} && NODE_V8_COVERAGE=${directory} NODE_OPTIONS=--enable-source-maps ${command} ${forwardedArgs} && ${script('portable-coverage')} store ${directory}`,
                ],
                { parallel: true }
            ),
            cache: true,
            inputs: ['test-source', '^dependency-files', ...inputs],
            outputs: [`${workspaceRoot}/.coverage/project/${projectName}/tmp/${kind}`],
        };
    };
    const thresholds = (['branches', 'functions', 'lines', 'statements'] as const)
        .map(metric => {
            const threshold = coverage[metric];
            return threshold === undefined ? '' : ` --${metric} ${threshold}`;
        })
        .join('');
    const checkPackageFlags = [
        ...(checkPackage.profile === undefined ? [] : [` --profile ${checkPackage.profile}`]),
        ...(checkPackage.floorTsconfig === false
            ? []
            : [` --floor-tsconfig ${quote(checkPackage.floorTsconfig)}`]),
    ].join('');

    return {
        biome: {
            // Part of `prepare`, so it formats on a developer's machine, and in CI fails on what was committed unformatted
            ...runCommands([`${script('biome-format')} $(test -n "$CI" || echo --write)`]),
            configurations: { check: { commands: ['biome format .'] } },
            cache: false,
        },
        eslint: {
            executor: 'nx:run-commands',
            options: {
                commands: ['{projectRoot}/node_modules/.bin/eslint {projectRoot} --color'],
                color: true,
            },
            configurations: { fix: { fix: true } },
            cache: true,
            inputs: [
                'eslint-input',
                'ts-source',
                '{projectRoot}/test/**/*',
                'package-files',
                'dependency-builds',
                '^dependency-files',
            ],
            outputs: [],
        },
        'check-package': {
            ...runCommands([`check-package${checkPackageFlags}`]),
            cache: true,
            inputs: [
                nodeVersion,
                '{projectRoot}/**/*',
                '!{projectRoot}/CHANGELOG.md',
                '!{projectRoot}/eslint.config.js',
                '!{projectRoot}/test/**/*',
                '{workspaceRoot}/.gitignore',
                // The catalog ranges `pnpm pack` writes and pnpm's peer exceptions; then, through the lockfile, the
                // installed versions of the dependencies whose peer ranges it checks against
                '{workspaceRoot}/pnpm-workspace.yaml',
                '{workspaceRoot}/pnpm-lock.yaml',
                'dependency-builds',
                ...checkPackage.inputs,
            ],
            outputs: [],
        },
        'update-ts-references': {
            executor: 'nx:noop',
            syncGenerators: ['@nx/js:typescript-sync'],
            cache: true,
            inputs: ['{projectRoot}/package.json', '{projectRoot}/tsconfig.json'],
            outputs: ['{projectRoot}/tsconfig.json'],
        },
        tsc: {
            ...runCommands(
                [
                    script('clean-dist'),
                    `${script('swc-compile')} ./src ./dist ${quote(configs.swc)}`,
                    tsc,
                    script('check-dist'),
                ],
                { parallel: false }
            ),
            cache: true,
            inputs: ['ts-source', 'dependency-builds', '^dependency-files'],
            outputs: ['{projectRoot}/dist'],
        },
        'tsc-test': {
            ...runCommands(
                [
                    'rm -rf ./dist-test',
                    `${script('swc-compile')} ./test ./dist-test ${quote(configs.swc)}`,
                    `${tsc} -p ./test`,
                ],
                { parallel: false }
            ),
            cache: true,
            inputs: ['test-source', '^dependency-files'],
            outputs: ['{projectRoot}/dist-test'],
        },
        'mocha-unit-test': testTarget(
            'unit',
            `mocha --config ${quote(configs.mocha)} --timeout ${mochaTimeout(unitTimeout)} --recursive "$PWD/dist-test/unit/**/*.spec.*js"`,
            [mochaTimeoutInput]
        ),
        'mocha-integration-test': testTarget(
            'integration',
            `mocha --config ${quote(configs.mocha)} --timeout ${mochaTimeout(integrationTimeout)} --recursive "$PWD/dist-test/integration/**/*.spec.*js"`,
            [mochaTimeoutInput]
        ),
        'vitest-unit-test': testTarget(
            'unit',
            `vitest run --config ${quote(configs.vitest)} --root .`
        ),
        'coverage-report': {
            ...runCommands([`${script('coverage-report')} ${quote(configs.c8)}${thresholds}`]),
            cache: true,
            inputs: [
                nodeVersion,
                'ts-source',
                { externalDependencies: ['c8'] },
                { dependentTasksOutputFiles: '.coverage/project/**/*.json', transitive: true },
            ],
            outputs: ['{workspaceRoot}/.coverage/project/{projectName}/report'],
        },
        'sync-injected': {
            ...runCommands([script('sync-injected')]),
            // Dependents hash the copies it writes, so it must never be skipped
            cache: false,
            outputs: ['{workspaceRoot}/.package-surface/{projectName}/package-surface.json'],
        },
    };
};
