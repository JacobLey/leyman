// Writes what xmllint says of each group of the W3C XML Schema test suite to .verdicts/xsdtests.json, for the
// test that compares xenever with it. Validating the suite with xmllint takes minutes of CPU and doesn't
// involve xenever, so the `xmllint-verdicts` target caches it apart from the test. That only holds while
// nothing here imports xenever, and every file imported from here, directly or not, is an input of the target
// in nx.json: test/integration/verdict-inputs.spec.ts fails when either stops being so. Run compiled, from
// dist-test/, as it shares its libraries with the tests.
/* eslint-disable n/no-top-level-await -- A script Node.js runs, never a module anything imports */
import { availableParallelism } from 'node:os';
import { pool } from './lib/pool.js';
import { extractSuite } from './lib/suites.js';
import { writeVerdicts } from './lib/verdicts.js';
import { xmllint } from './lib/xmllint.js';
import { readXsdTests, scanSchema } from './lib/xsdtests.js';

const { root, remove } = await extractSuite('xsdtests');
try {
    const cases = await readXsdTests(root);
    const verdicts = await pool(
        cases,
        availableParallelism(),
        async ({ id, documents, instances }) => {
            const { outside, files } = await scanSchema(root, documents);
            // The test only compares schemas inside xenever's subset.
            return outside.size > 0
                ? null
                : ([
                      id,
                      await xmllint(
                          root,
                          files,
                          instances.map(({ document }) => document)
                      ),
                  ] as const);
        }
    );
    await writeVerdicts(verdicts.filter(verdict => verdict !== null));
} finally {
    await remove();
}
