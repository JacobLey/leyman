// Gives each anonymous function in a directory of V8 coverage files a name, so `c8 report` counts it.
//
// c8 counts a function by its name, and otherwise only sees the lines no call reached
// (https://github.com/istanbuljs/v8-to-istanbul/blob/v9.3.0/lib/v8-to-istanbul.js#L170-L240). A callback that shares
// its line with code that ran, as in `xs.toSorted((a, b) => a - b)` or `promise.catch(() => {})`, has neither: it is
// at 100% with no test ever calling it. V8 does record the call count, 0. With a name, c8 holds it to the `functions`
// threshold like any other function, and `/* c8 ignore next */` applies to it as it does to them.
//
// What V8 doesn't record, no name brings back: a default parameter never used, or a `?.` that never found `undefined`.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const [dir] = process.argv.slice(2);

for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    const coverage = JSON.parse(readFileSync(file, 'utf8'));
    for (const { functions } of coverage.result) {
        for (const recorded of functions) {
            // The script itself, which V8 records as an anonymous function too, starts at 0
            if (recorded.functionName === '' && recorded.ranges[0].startOffset > 0) {
                recorded.functionName = '(anonymous)';
            }
        }
    }
    writeFileSync(file, JSON.stringify(coverage));
}
