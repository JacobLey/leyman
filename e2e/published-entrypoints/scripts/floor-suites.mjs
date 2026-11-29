// Runs the test suites of each published package on its exact floor, with that floor's binary (see `floors.mjs`):
// the same suites as its `mocha-unit-test`, `mocha-integration-test` and `vitest-unit-test` targets, from its
// compiled `dist-test`, without coverage. Every package runs, and it fails at the end naming the suites that failed.
//
// Only the test runners run on the floor's Node.js: this script, Nx and pnpm stay on the toolchain's.

import { floorBinaries } from './floors.mjs';
import { didSuitePass, packageSuites, publishedPackages } from './packages.mjs';

const packages = publishedPackages();
// Resolved up front, so a missing floor fails before any suite runs
const binaries = floorBinaries(packages.map(pkg => pkg.floor).filter(floor => floor !== null));

const failed = [];
for (const pkg of packages) {
    for (const [target, args] of packageSuites(pkg)) {
        if (pkg.floor === null) {
            throw new Error(`${pkg.name} has ${target} but no engines.node floor to run it on`);
        }
        console.log(`Running ${pkg.name}:${target} on Node.js ${pkg.floor}`);
        if (!didSuitePass(binaries.get(pkg.floor), pkg, args)) {
            failed.push(`${pkg.name}:${target} on Node.js ${pkg.floor}`);
        }
    }
}

if (failed.length > 0) {
    console.error('Failed:');
    for (const name of failed) {
        console.error(`  ${name}`);
    }
    process.exitCode = 1;
}
