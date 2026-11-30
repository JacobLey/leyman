import { readFile } from 'node:fs/promises';

interface TestSuiteFile {
    readonly tests: readonly {
        readonly description: string;
        readonly tests: readonly {
            readonly description: string;
            readonly data: unknown;
            readonly valid: boolean;
        }[];
    }[];
}

export interface StringCase {
    readonly description: string;
    readonly data: string;
    readonly valid: boolean;
}

/**
 * The string cases of a format's file in the JSON Schema Test Suite, copied into `test/data/json-schema-test-suite`
 * from `validation/tests/` at commit e2a68a15cd490750fd6b95e604e4054d7d978d1f of
 * https://github.com/json-schema-org/JSON-Schema-Test-Suite. Cases that check an invalid value passes because a format
 * is only an annotation by default are left out, as juniper-validator asserts formats.
 *
 * @param format - format name
 * @returns each string case
 */
export const stringCases = async (format: string): Promise<StringCase[]> => {
    const file = JSON.parse(
        await readFile(
            new URL(
                `../../test/data/json-schema-test-suite/format-${format}.json`,
                import.meta.url
            ),
            'utf8'
        )
    ) as TestSuiteFile;
    return file.tests.flatMap(group =>
        group.tests
            .filter(
                (testCase): testCase is StringCase =>
                    typeof testCase.data === 'string' &&
                    !testCase.description.includes('only an annotation')
            )
            .map(({ description, data, valid }) => ({
                description: `${group.description}: ${description}`,
                data,
                valid,
            }))
    );
};
