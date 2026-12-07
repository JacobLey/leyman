import type { Reporter, TestModule } from 'vitest/node';
import { writeFile } from 'node:fs/promises';

/**
 * Write the errors of each suite, such as a failed `beforeAll` hook, which Vitest's JSON report leaves out, to the
 * file named by the `SUITE_ERRORS_FILE` environment variable, as a JSON array of `<suite>: <message>`.
 */
export default class SuiteErrorsReporter implements Reporter {
    public async onTestRunEnd(testModules: readonly TestModule[]): Promise<void> {
        const errors = testModules.flatMap(testModule =>
            [...testModule.children.allSuites()].flatMap(testSuite =>
                testSuite.errors().map(({ message }) => `${testSuite.fullName}: ${message}`)
            )
        );
        // eslint-disable-next-line n/no-process-env -- Vitest constructs the reporter, so the path can only come through the environment
        await writeFile(process.env.SUITE_ERRORS_FILE!, JSON.stringify(errors));
    }
}
