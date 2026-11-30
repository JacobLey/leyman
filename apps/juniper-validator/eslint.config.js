import configGenerator from '@leyman/eslint-config';
import generatedSignature from 'generated-signature/eslint';
import juniper from 'juniper/eslint';
import packageJson from './package.json' with { type: 'json' };

export default [
    ...(await configGenerator({
        configUrl: import.meta.url,
        plugins: [generatedSignature, juniper],
        packageJson,
    })),
    {
        languageOptions: {
            parserOptions: {
                projectService: {
                    // No tsconfig, so lint nested scripts like top-level files
                    allowDefaultProject: ['*.js', 'scripts/*.mjs'],
                },
            },
        },
    },
    {
        // A script run by hand to regenerate `src/idna-tables.ts`, not a module anyone imports
        files: ['scripts/**'],
        languageOptions: {
            globals: { Buffer: 'readonly', process: 'readonly' },
        },
        rules: {
            // Plain JS can't declare parameter or return types
            '@typescript-eslint/explicit-function-return-type': 'off',
            '@typescript-eslint/explicit-module-boundary-types': 'off',
            // An entry point, so nothing waits on it
            'n/no-top-level-await': 'off',
        },
    },
];
