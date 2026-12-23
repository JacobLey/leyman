import { stringToUint8Array } from 'uint8array-extras';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { describeDifference } from '#internal/lib/difference.js';

const describe = (existing: string, content: string, isLfText = true): string =>
    describeDifference({
        existing: stringToUint8Array(existing),
        content: stringToUint8Array(content),
        isLfText,
    });

suite('describeDifference', () => {
    test('Names the first line that differs, and shows it in both', () => {
        expect(describe('a\nb\nc\n', 'a\nB\nC\n')).to.equal('line 2: expected "B", found "b"');
    });

    test('Shows whitespace', () => {
        expect(describe('{\n\t"a": 1\n}\n', '{\n  "a": 1\n}\n')).to.equal(
            String.raw`line 2: expected "  \"a\": 1", found "\t\"a\": 1"`
        );
    });

    test('A file with more lines', () => {
        expect(describe('a\nb\n', 'a')).to.equal('line 2: expected end of file, found "b"');
    });

    test('A file with fewer lines', () => {
        expect(describe('a', 'a\nb\n')).to.equal('line 2: expected "b", found end of file');
    });

    test('A file with more lines that differs earlier', () => {
        expect(describe('x\nb\nc\n', 'a\nb\n')).to.equal('line 1: expected "a", found "x"');
    });

    test('Keeps a line of exactly the longest length', () => {
        expect(describe('x'.repeat(60), 'y'.repeat(60))).to.equal(
            `line 1: expected "${'y'.repeat(60)}", found "${'x'.repeat(60)}"`
        );
    });

    test('Cuts long lines', () => {
        expect(describe('x'.repeat(100), `${'x'.repeat(59)}yz`)).to.equal(
            `line 1: expected "${'x'.repeat(59)}y"…, found "${'x'.repeat(60)}"…`
        );
    });

    test('Shows the first character that differs in a long line', () => {
        const start = 'x'.repeat(60);
        expect(describe(`${start}b`, `${start}a`)).to.equal(
            `line 1: expected …"${'x'.repeat(20)}a", found …"${'x'.repeat(20)}b"`
        );
        expect(describe(start, `${start}${'y'.repeat(50)}`)).to.equal(
            `line 1: expected …"${'x'.repeat(20)}${'y'.repeat(40)}"…, found …"${'x'.repeat(20)}"`
        );
    });

    test('Counts \\r\\n in the file as \\n when the content has none', () => {
        expect(describe('a\r\nb\r\n', 'a\nc\n')).to.equal('line 2: expected "c", found "b"');
        expect(describe('a\nb\n', 'a\r\nb\r\n', false)).to.equal(
            String.raw`line 1: expected "a\r", found "a"`
        );
    });

    test('Bytes that decode to the same text', () => {
        expect(
            describeDifference({
                existing: new Uint8Array([0xff]),
                content: new Uint8Array([0xfe]),
                isLfText: false,
            })
        ).to.equal('bytes differ');
    });
});
