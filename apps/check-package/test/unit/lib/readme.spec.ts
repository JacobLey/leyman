import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { readmeProblems } from '#internal/lib/readme.js';

const check = (contents: Readonly<Record<string, string>>): string[] =>
    readmeProblems({ files: Object.keys(contents), read: file => contents[file]! });

const tooLong = (file: string, size: string): string =>
    `readme: "${file}" has about ${size} characters, and npm shows only the first 65,536. Shorten it, such as by moving its reference to a page it links to.`;

suite('readmeProblems', () => {
    test('Accepts a README npm shows in full', () => {
        expect(check({ 'README.md': 'a'.repeat(65_536) })).to.deep.equal([]);
    });

    test('Reports one character more', () => {
        expect(check({ 'README.md': 'a'.repeat(65_537) })).to.deep.equal([
            tooLong('README.md', '66,000'),
        ]);
    });

    test('Rounds the size to thousands', () => {
        const problems = [tooLong('README.md', '102,000')];
        expect(check({ 'README.md': 'a'.repeat(101_500) })).to.deep.equal(problems);
        expect(check({ 'README.md': 'a'.repeat(102_499) })).to.deep.equal(problems);
    });

    test('Counts code points, not UTF-16 code units or bytes', () => {
        // One code point, two code units and four bytes
        expect(check({ 'README.md': '🚀'.repeat(65_536) })).to.deep.equal([]);
        expect(check({ 'README.md': '🚀'.repeat(65_537) })).to.have.length(1);
    });

    test('Finds the README in any case', () => {
        expect(check({ 'index.js': '', 'ReadMe.MD': 'a'.repeat(70_000) })).to.deep.equal([
            tooLong('ReadMe.MD', '70,000'),
        ]);
    });

    test('Leaves out every other file', () => {
        const long = 'a'.repeat(70_000);
        expect(
            check({
                'README.md.txt': long,
                'WHY-README.md': long,
                'dist/README.md': long,
                'package.json': '{}',
            })
        ).to.deep.equal([]);
    });
});
