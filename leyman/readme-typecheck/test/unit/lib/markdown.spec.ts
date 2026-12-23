import { expect } from '@leyman/expect';
import { MarkdownError, parseMarkdown } from '@leyman/readme-typecheck';
import { suite, test } from 'mocha-chain';

const parse = (...lines: string[]): ReturnType<typeof parseMarkdown> =>
    parseMarkdown(lines.join('\n'), 'README.md');

const failure = (reason: string, ...lines: string[]): void => {
    expect(() => parse(...lines))
        .to.throw(MarkdownError, reason)
        .with.property('name', 'MarkdownError');
};

suite('parseMarkdown', () => {
    test('Reads each fenced block', () => {
        expect(
            parse('# Title', '', '```ts', 'const a = 1;', '```', '', '~~~~', '```ts', '~~~~')
        ).to.deep.equal([
            {
                language: 'ts',
                indent: '',
                fence: '```ts',
                start: 2,
                end: 4,
                lines: ['const a = 1;'],
                twoslash: undefined,
            },
            {
                language: '',
                indent: '',
                fence: '~~~~',
                start: 6,
                end: 8,
                lines: ['```ts'],
                twoslash: undefined,
            },
        ]);
    });

    test('Takes the first word of the info string', () => {
        expect(parse('````md title', '```ts', '```', '````')).to.have.nested.property(
            '[0].language',
            'md'
        );
    });

    test('Leaves blocks of other languages as they are labelled', () => {
        expect(
            parse('```tsx', '```', '```ts-node', '```', '> ```sh', '> ```').map(
                ({ language }) => language
            )
        ).to.deep.equal(['tsx', 'ts-node']);
    });

    test('Attaches a twoslash comment to the block under it', () => {
        expect(
            parse(
                '- Item',
                '',
                '  <!-- twoslash',
                '  declare const a: number;',
                '  // @errors: 2322',
                '  -->',
                '',
                '  ```typescript',
                '  const b: string = a;',
                '  ```'
            )
        ).to.deep.equal([
            {
                language: 'typescript',
                indent: '  ',
                fence: '  ```typescript',
                start: 7,
                end: 9,
                lines: ['  const b: string = a;'],
                twoslash: {
                    start: 2,
                    lines: ['  declare const a: number;', '  // @errors: 2322'],
                },
            },
        ]);
    });

    test('Leaves a comment inside a block alone', () => {
        expect(parse('```md', '<!-- twoslash', '```')).to.have.nested.property(
            '[0].lines[0]',
            '<!-- twoslash'
        );
    });

    suite('Fails', () => {
        for (const label of ['TypeScript', 'mts', 'cts', 'ts{1}', 'ts:index.ts']) {
            test(`On a TypeScript block labelled ${label}`, () => {
                failure(
                    `README.md:1: a TypeScript block is labelled ts or typescript to be checked, not ${label}`,
                    `\`\`\`${label}`,
                    '```'
                );
            });
        }

        test('On a TypeScript block in a blockquote', () => {
            failure(
                'README.md:3: a TypeScript block in a blockquote is not checked: move it out',
                '> [!NOTE]',
                '> For example:',
                '> ```ts',
                '> const a = 1;',
                '> ```'
            );
        });

        test('On a comment that opens with more', () => {
            failure(
                'README.md:1: a twoslash comment opens with a line that is exactly "<!-- twoslash"',
                '<!-- twoslash -->',
                '```ts',
                '```'
            );
        });

        test('On a comment closed inside a line', () => {
            failure(
                'README.md:2: a twoslash comment closes with a line that is exactly "-->"',
                '<!-- twoslash',
                'declare const a: number; -->',
                '```ts',
                '```'
            );
        });

        test('On a comment never closed', () => {
            failure(
                'README.md:2: a twoslash comment closes with a line that is exactly "-->"',
                '<!-- twoslash',
                'declare const a: number;'
            );
        });

        test('On a comment above anything but a TypeScript fence', () => {
            failure(
                'README.md:4: a twoslash comment is followed by a ```ts fence',
                '<!-- twoslash',
                '-->',
                '',
                '```js',
                '```'
            );
            failure(
                'README.md:3: a twoslash comment is followed by a ```ts fence',
                '<!-- twoslash',
                '-->',
                'Text',
                '```ts',
                '```'
            );
            failure(
                'README.md:3: a twoslash comment is followed by a ```ts fence',
                '<!-- twoslash',
                '-->'
            );
        });

        test('On a twoslash directive in a TypeScript block', () => {
            for (const directive of [
                '// ---cut---',
                '// @errors: 2322',
                '// @noErrors',
                '// @filename: a.ts',
                '// @showEmit',
            ]) {
                failure(
                    'README.md:2: a twoslash directive belongs in a twoslash comment above the block',
                    '```ts',
                    directive,
                    '```'
                );
            }
        });

        test('On a block never closed', () => {
            failure('README.md:2: a code block is never closed', 'Text', '```ts', 'const a = 1;');
        });
    });

    test('Allows twoslash directives in other blocks', () => {
        expect(parse('```md', '// @errors: 2322', '```')).to.have.length(1);
    });
});
