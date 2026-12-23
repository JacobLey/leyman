import type { Linter } from 'eslint';

/**
 * Rules that report only what the rules named for each already report, so are off: each problem is reported once.
 * Every rule named stays on.
 */
export const duplicateRules: Readonly<Record<string, readonly string[]>> = {
    // Regular expressions
    'require-unicode-regexp': ['regexp/require-unicode-regexp'],
    'no-control-regex': ['regexp/no-control-character'],
    'no-empty-character-class': ['regexp/no-empty-character-class'],
    'no-regex-spaces': ['regexp/prefer-quantifier'],
    'no-useless-backreference': ['regexp/no-useless-backreference'],
    'prefer-named-capture-group': ['regexp/prefer-named-capture-group'],
    'sonarjs/concise-regex': [
        'regexp/no-useless-quantifier',
        'regexp/prefer-d',
        'regexp/prefer-plus-quantifier',
        'regexp/prefer-question-quantifier',
        'regexp/prefer-star-quantifier',
        'regexp/prefer-w',
    ],
    'sonarjs/duplicates-in-character-class': ['regexp/no-dupe-characters-character-class'],
    'sonarjs/no-control-regex': ['regexp/no-control-character'],
    // Both also report `match(regex)` where `regex` may be global, which `exec` can't replace
    'regexp/prefer-regexp-exec': ['@typescript-eslint/prefer-regexp-exec'],
    'sonarjs/prefer-regexp-exec': ['@typescript-eslint/prefer-regexp-exec'],
    'sonarjs/no-empty-alternatives': ['regexp/no-empty-alternative'],
    'sonarjs/no-empty-character-class': ['regexp/no-empty-character-class'],
    'sonarjs/no-empty-group': ['regexp/no-empty-group'],
    // The core rules also report duplicate flags and escaped surrogate pairs, which regexp's don't
    'sonarjs/no-invalid-regexp': ['no-invalid-regexp'],
    'sonarjs/no-misleading-character-class': ['no-misleading-character-class'],
    'sonarjs/no-regex-spaces': [
        'regexp/optimal-quantifier-concatenation',
        'regexp/prefer-quantifier',
    ],
    'sonarjs/single-char-in-character-classes': ['regexp/no-useless-character-class'],
    'sonarjs/slow-regex': ['regexp/no-super-linear-backtracking'],
    'sonarjs/super-linear-regex': ['regexp/no-super-linear-move'],

    // Unused code
    'sonarjs/no-dead-store': ['@typescript-eslint/no-unused-vars', 'no-useless-assignment'],
    'sonarjs/no-unused-vars': ['@typescript-eslint/no-unused-vars'],
    'sonarjs/unused-import': ['@typescript-eslint/no-unused-vars'],

    // Imports
    'import-x/no-named-default': ['unicorn/no-named-default'],
    'import-x/no-empty-named-blocks': ['unicorn/require-module-specifiers'],
    'no-duplicate-imports': ['import-x/no-duplicates'],
    'sonarjs/no-require-or-define': [
        '@typescript-eslint/no-require-imports',
        'import-x/no-amd',
        'import-x/no-commonjs',
    ],
    'unicorn/prefer-node-protocol': ['n/prefer-node-protocol'],

    // Control flow
    'sonarjs/for-in': ['guard-for-in'],
    'sonarjs/for-loop-increment-sign': ['for-direction'],
    'sonarjs/generator-without-yield': ['require-yield'],
    'sonarjs/no-collapsible-if': ['unicorn/no-lonely-if'],
    'sonarjs/no-fallthrough': ['no-fallthrough'],
    'sonarjs/no-identical-conditions': ['no-dupe-else-if', 'no-duplicate-case'],
    // In JavaScript the core `consistent-return` takes its setting
    'sonarjs/no-inconsistent-returns': ['@typescript-eslint/consistent-return'],
    'sonarjs/no-labels': ['no-labels'],
    'sonarjs/no-nested-conditional': ['no-nested-ternary'],
    'sonarjs/no-redundant-jump': ['no-useless-return', 'unicorn/no-useless-continue'],
    'sonarjs/no-useless-catch': ['no-useless-catch'],
    'sonarjs/prefer-default-last': ['default-case-last'],
    'sonarjs/prefer-single-boolean-return': ['unicorn/prefer-boolean-return'],

    // Shorthands and redundant code
    'no-else-return': ['unicorn/no-useless-else'],
    // `no-var` reports the `var` declarations unicorn's rule leaves alone
    'no-undef-init': ['no-var', 'unicorn/no-useless-undefined'],
    'unicorn/logical-assignment-operators': ['logical-assignment-operators'],
    'unicorn/no-negated-condition': ['no-negated-condition'],
    'unicorn/no-useless-concat': ['no-useless-concat'],
    'unicorn/operator-assignment': ['operator-assignment'],

    // Everything else
    '@typescript-eslint/require-array-sort-compare': ['unicorn/require-array-sort-compare'],
    'sonarjs/block-scoped-var': ['block-scoped-var'],
    'sonarjs/no-array-delete': ['@typescript-eslint/no-array-delete'],
    'n/no-process-exit': ['unicorn/no-process-exit'],
    'sonarjs/arguments-usage': ['prefer-rest-params'],
    'sonarjs/code-eval': ['no-eval', 'no-new-func'],
    'sonarjs/constructor-for-side-effects': ['no-new'],
    // Also reports re-exports and object literal properties, without TypeScript's internal API
    'sonarjs/deprecation': ['@typescript-eslint/no-deprecated'],
    'sonarjs/no-alphabetical-sort': ['unicorn/require-array-sort-compare'],
    'sonarjs/no-misleading-array-reverse': ['unicorn/no-array-reverse', 'unicorn/no-array-sort'],
    'sonarjs/no-primitive-wrappers': [
        '@typescript-eslint/no-wrapper-object-types',
        'no-new-wrappers',
    ],
    'sonarjs/no-reference-error': ['no-undef'],
    'sonarjs/no-duplicate-in-composite': ['@typescript-eslint/no-duplicate-type-constituents'],
    'sonarjs/prefer-promise-shorthand': ['unicorn/prefer-promise-static-methods'],
    'unicorn/no-this-assignment': ['@typescript-eslint/no-this-alias'],
};

/**
 * Rules that need no types, each reporting what the type-aware rule named for it reports more precisely. The
 * type-aware rule is on for TypeScript, and this one for JavaScript, which is linted without types.
 */
export const untypedTwins: Readonly<Record<string, string>> = {
    // Reads the JSDoc of what a file imports. The typed rule also reports uses of members and re-exports
    'import-x/no-deprecated': '@typescript-eslint/no-deprecated',
    // Report any `match` or `test`, whether or not it is a string's
    'unicorn/prefer-regexp-exec': '@typescript-eslint/prefer-regexp-exec',
    'unicorn/prefer-string-starts-ends-with': '@typescript-eslint/prefer-string-starts-ends-with',
    // Can't tell an array's `length` from any other, e.g. a `size` weight
    'unicorn/no-impossible-length-comparison': 'sonarjs/no-collection-size-mischeck',
};

/**
 * The rules for TypeScript: each duplicate and untyped twin off.
 *
 * @returns rule settings
 */
export const duplicatesOff = (): Linter.RulesRecord =>
    Object.fromEntries(
        [...Object.keys(duplicateRules), ...Object.keys(untypedTwins)].map(rule => [rule, 'off'])
    );

/**
 * The rules for JavaScript: each untyped twin on, and the type-aware rule it stands in for off.
 *
 * @returns rule settings
 */
export const untypedTwinsOn = (): Linter.RulesRecord =>
    Object.fromEntries(
        Object.entries(untypedTwins).flatMap(([untyped, typed]) => [
            [untyped, 'error'],
            [typed, 'off'],
        ])
    );
