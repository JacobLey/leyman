// What `floor-test` and `floor-suites` share: the Node.js binary to test each support floor with (the floors themselves
// are in `packages.mjs`).
//
// A floor is the exact oldest version `engines.node` allows, so `>=24` is 24.0.0 and `>=22.12` is 22.12.0. Its binary
// is `$NODE_FLOORS/<version>/bin/node`: Dagger puts one there for each floor (`nodeFloorImages` in `dagger/main.go`),
// and a floor without one fails rather than being skipped or tested on another version.

import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * The Node.js binary for each floor, under `NODE_FLOORS`, checked to be that exact version.
 *
 * @param floors - the floors to test
 * @returns each floor's binary, by floor
 * @throws {Error} naming every floor without a binary of its version
 */
export const floorBinaries = floors => {
    const directory = process.env.NODE_FLOORS;
    if (!directory) {
        throw new Error(
            'Set NODE_FLOORS to a directory with a Node.js binary at <version>/bin/node for each floor'
        );
    }
    const binaries = new Map();
    const missing = [];
    const unique = new Set(floors);
    for (const floor of unique) {
        const binary = path.join(directory, floor, 'bin', 'node');
        let version;
        try {
            version = execFileSync(binary, ['-p', 'process.versions.node'], {
                encoding: 'utf8',
            }).trim();
        } catch {
            version = null;
        }
        if (version === floor) {
            binaries.set(floor, binary);
        } else {
            missing.push(`${floor} (${binary}: ${version ?? 'not runnable'})`);
        }
    }
    if (missing.length > 0) {
        throw new Error(
            `No Node.js binary for these floors, add them to nodeFloorImages in dagger/main.go:\n  ${missing.join('\n  ')}`
        );
    }
    return binaries;
};
