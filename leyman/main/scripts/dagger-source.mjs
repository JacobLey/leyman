// Whether a script runs in CI, and whether it runs in the source Dagger tests, which leaves out `.devcontainer`,
// `.github`, `.git` and most of the roots (`New` in `dagger/main.go`). Has no dependencies, so the scripts CI runs
// straight from the checkout, before installing, can use it.

import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * `CI` set to anything but empty, `0` or `false`, as the nx-plugin's generators read it.
 */
export const isCi = !['', '0', 'false', undefined].includes(process.env.CI);

/**
 * Whether this is the source Dagger tests: CI without the `.devcontainer` that every checkout has. A checkout missing
 * it, in CI or not, still runs the script, which then fails on what it can't find rather than passing silently.
 *
 * @param root - the workspace root
 * @returns true inside the source Dagger tests
 */
export const isInDaggerSource = root => isCi && !existsSync(path.join(root, '.devcontainer'));
