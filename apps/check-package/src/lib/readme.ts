import type { Tarball } from './tarball.js';

/**
 * How much of a README npm keeps, in Unicode code points. The rest is in the package, but not on its page.
 *
 * The registry cuts a README at 64 KB, says npm's blog, without its unit:
 * https://blog.npmjs.org/post/153186129005/zero-one-infinity-readmes. Measured in December 2026, the `readme` in
 * https://registry.npmjs.org/eslint-plugin-unicorn (81.0.2) is exactly the first 65,536 code points of the published
 * file, which are 65,793 UTF-16 code units and 67,277 bytes. Those of type-fest 6.0.3 and ky 2.3.0 are cut the same way.
 */
const npmReadmeLimit = 65_536;
const thousand = 1000;

const format = (count: number): string => count.toLocaleString('en-US');

/**
 * Checks that npm shows the whole README.
 *
 * @param tarball - the package as it is published
 * @param tarball.files - its paths
 * @param tarball.read - reads one of them
 * @returns the problem, if there is one
 */
export const readmeProblems = ({ files, read }: Pick<Tarball, 'files' | 'read'>): string[] => {
    // In any case, as npm and pnpm find it
    const readme = files.find(file => /^readme\.md$/iv.test(file));
    if (readme === undefined) {
        return [];
    }
    // eslint-disable-next-line @typescript-eslint/no-misused-spread -- Code points, as npm counts
    const { length } = [...read(readme)];
    if (length <= npmReadmeLimit) {
        return [];
    }
    // To the nearest thousand, so that accepting the problem survives small edits
    const size = format(Math.round(length / thousand) * thousand);
    return [
        `readme: "${readme}" has about ${size} characters, and npm shows only the first ${format(npmReadmeLimit)}. Shorten it, such as by moving its reference to a page it links to.`,
    ];
};
