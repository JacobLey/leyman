import configGenerator from '@leyman/eslint-config';
import packageJson from './package.json' with { type: 'json' };

export default [
    ...(await configGenerator({ configUrl: import.meta.url, node: true, packageJson })),
    {
        // The database clients stay in src/data, whose loaders and fetchers return rows only the gate reads
        files: ['src/**/*.ts'],
        ignores: ['src/data/**'],
        rules: {
            'no-restricted-imports': [
                'error',
                {
                    paths: [
                        'pg',
                        'drizzle-orm',
                        'drizzle-orm/node-postgres',
                        'drizzle-orm/pg-core',
                    ].map(name => ({
                        name,
                        message: 'Query through src/data, which returns rows only the gate reads.',
                    })),
                },
            ],
        },
    },
];
