import configGenerator from '@leyman/eslint-config';
import packageJson from './package.json' with { type: 'json' };

export default [
    ...(await configGenerator({ configUrl: import.meta.url, packageJson })),
    {
        // Frozen 1.x source, patched only for bugs: rules added since would rewrite it without changing what it does
        files: ['src/**/*.ts'],
        linterOptions: { reportUnusedDisableDirectives: 'off' },
        rules: {
            '@eslint-community/eslint-comments/require-description': 'off',
            'jsdoc/require-throws-type': 'off',
            'regexp/no-useless-flag': 'off',
            'regexp/require-unicode-sets-regexp': 'off',
            'regexp/unicode-escape': 'off',
            'unicorn/consistent-boolean-name': 'off',
            'unicorn/no-break-in-nested-loop': 'off',
            'unicorn/prefer-continue': 'off',
            'unicorn/prefer-unicode-code-point-escapes': 'off',
            'unicorn/single-line-block-comment-style': 'off',
        },
    },
];
