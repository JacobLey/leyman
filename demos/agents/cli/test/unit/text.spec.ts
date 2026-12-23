import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { printable, printableJson } from '#internal/lib/text.js';

suite('printable', () => {
    for (const [name, text] of [
        ['Latin, with accents typed either way', 'Café Cafe\u{301}'],
        ['other scripts', 'Привет, 世界 — שלום नमस्ते'],
        ['punctuation, symbols and spaces', '“100%” ≠ €5, a\u{A0}b\u{3000}c'],
        ['emoji, held together by a zero-width joiner', '🐑 ❤️ 👩‍👩‍👧‍👦 👋🏽 🇳🇱 1️⃣'],
    ] as const) {
        test(`Keeps ${name}`, () => {
            expect(printable(text)).to.equal(text);
        });
    }

    for (const [name, text, expected] of [
        ['an escape sequence', 'Red\u{1B}[31m', String.raw`Red\u001b[31m`],
        ['its one-character form', 'Red\u{9B}31m', String.raw`Red\u009b31m`],
        ['lines and carriage returns', 'a\r\nb\u{2028}c', String.raw`a\u000d\u000ab\u2028c`],
        ['what reorders the text around it', 'a\u{202E}b\u{2066}c', String.raw`a\u202eb\u2066c`],
        ['what shows as nothing', 'a\u{200B}b\u{200D}c\u{FEFF}', String.raw`a\u200bb\u200dc\ufeff`],
        ['a tag, which hides text in another plane', 'a\u{E0041}', String.raw`a\udb40\udc41`],
        ['a blank that is a letter', 'a\u{3164}', String.raw`a\u3164`],
        ['private use', '\u{E000}', String.raw`\ue000`],
        ['half of a surrogate pair', 'a\u{D83D}', String.raw`a\ud83d`],
    ] as const) {
        test(`Escapes ${name}`, () => {
            expect(printable(text)).to.equal(expected);
        });
    }

    test('Leaves the characters it is told to keep', () => {
        expect(printable('One\n\tTwo\rThree', ['\n', '\t'])).to.equal('One\n\tTwo\\u000dThree');
    });
});

suite('printableJson', () => {
    test('Parses back to what it was given', () => {
        const value = { title: 'a\u{202E}\u{1B}"\\\n\u{E0041}🐑\u{D83D}', tags: ['\u{200B}'] };

        const json = printableJson(value);

        // The sheep, and nothing else beyond what a terminal shows of ASCII
        expect(json.replace('🐑', '')).to.match(/^[\p{ASCII}--\p{Cc}]+$/v);
        expect(JSON.parse(json)).to.deep.equal(value);
    });
});
