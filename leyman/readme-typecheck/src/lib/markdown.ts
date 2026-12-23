/**
 * Info strings of the fences whose code is TypeScript.
 */
export const typescriptLanguages: ReadonlySet<string> = new Set(['ts', 'typescript']);

// Any other label of TypeScript, such as `TypeScript`, `mts`, `ts{1}` or `ts:index.ts`, but not `tsx`
const otherTypescript = /^(?:[cm]?ts|typescript)(?![\w\-])/iv;
const quotedFence = /^\s*(?:>\s*)+(?:`{3,}|~{3,})(?<language>[^\s`]*)/v;

/**
 * Whether a fence's label says TypeScript, however it is spelled.
 *
 * @param language - the first word of the fence's info string
 * @returns `true` for TypeScript
 */
const isTypescript = (language: string): boolean => otherTypescript.test(language);

/**
 * A twoslash comment: lines compiled above a code block but not shown, since GitHub and npm hide HTML comments.
 */
export interface TwoslashComment {
    /**
     * Index of its `<!-- twoslash` line, from 0.
     */
    readonly start: number;
    /**
     * The lines between `<!-- twoslash` and `-->`, as written.
     */
    readonly lines: readonly string[];
}

/**
 * A fenced code block.
 */
export interface CodeBlock {
    /**
     * The first word of the fence's info string (`ts`, `sh`), empty when it has none.
     */
    readonly language: string;
    /**
     * The whitespace before the opening fence, as in a list item.
     */
    readonly indent: string;
    /**
     * The opening fence, as written.
     */
    readonly fence: string;
    /**
     * Index of the opening fence's line, from 0.
     */
    readonly start: number;
    /**
     * Index of the closing fence's line.
     */
    readonly end: number;
    /**
     * The lines between the fences, as written.
     */
    readonly lines: readonly string[];
    /**
     * The twoslash comment right above it, if any.
     */
    readonly twoslash: TwoslashComment | undefined;
}

/**
 * A Markdown file that breaks the rules of twoslash comments, or leaves a code block open.
 */
export class MarkdownError extends Error {
    public override readonly name = 'MarkdownError';
}

// Lines twoslash reads as its own, which would show on GitHub inside a block
const twoslashDirective = /^\s*\/\/\s*(?:-{3}cut|@(?:errors|filename|noErrors|showEmit)\b)/v;
const openingFence = /^(?<marker>`{3,}|~{3,})(?<language>[^\s`]*)/v;
const commentStart = /^(?<indent>\s*)<!--\s*twoslash/v;

type Fail = (index: number, reason: string) => never;

/**
 * The twoslash comment starting at a line, if one does, and the line of the fence under it.
 *
 * @param lines - the file's lines
 * @param start - index of the line
 * @param fail - throws for a line
 * @returns the comment and the index of the fence's line, or nothing when no comment starts at the line
 */
const readComment = (
    lines: readonly string[],
    start: number,
    fail: Fail
): { comment: TwoslashComment; fence: number } | undefined => {
    const line = lines[start]!;
    const indent = commentStart.exec(line)?.groups?.indent;
    if (indent === undefined) {
        return undefined;
    }
    if (line !== `${indent}<!-- twoslash`) {
        fail(start, 'a twoslash comment opens with a line that is exactly "<!-- twoslash"');
    }
    const end = lines.findIndex((other, index) => index > start && other.includes('-->'));
    if (end === -1 || lines[end] !== `${indent}-->`) {
        fail(
            end === -1 ? lines.length - 1 : end,
            'a twoslash comment closes with a line that is exactly "-->"'
        );
    }
    // Biome puts a blank line between a comment and a fence in a list item
    let fence = end + 1;
    while (lines[fence] === '') {
        fence++;
    }
    const opening = openingFence.exec(lines[fence]?.trim() ?? '')?.groups;
    if (
        lines[fence]?.startsWith(`${indent}\`\`\``) !== true ||
        opening?.marker !== '```' ||
        !typescriptLanguages.has(opening.language!)
    ) {
        fail(fence, 'a twoslash comment is followed by a ```ts fence');
    }
    return { comment: { start, lines: lines.slice(start + 1, end) }, fence };
};

/**
 * The fenced code block opening at a line.
 *
 * @param lines - the file's lines
 * @param start - index of the opening fence's line
 * @param twoslash - the comment above it, if any
 * @param fail - throws for a line
 * @returns the block, or nothing when no fence opens at the line
 */
const readBlock = (
    lines: readonly string[],
    start: number,
    twoslash: TwoslashComment | undefined,
    fail: Fail
): CodeBlock | undefined => {
    const fence = lines[start]!;
    const opening = openingFence.exec(fence.trim())?.groups;
    if (!opening) {
        if (isTypescript(quotedFence.exec(fence)?.groups?.language ?? '')) {
            fail(start, 'a TypeScript block in a blockquote is not checked: move it out');
        }
        return undefined;
    }
    const { marker, language = '' } = opening;
    if (isTypescript(language) && !typescriptLanguages.has(language)) {
        fail(
            start,
            `a TypeScript block is labelled ts or typescript to be checked, not ${language}`
        );
    }
    const end = lines.findIndex((line, index) => index > start && line.trim() === marker);
    if (end === -1) {
        fail(start, 'a code block is never closed');
    }
    const content = lines.slice(start + 1, end);
    const directive = typescriptLanguages.has(language)
        ? content.findIndex(line => twoslashDirective.test(line))
        : -1;
    if (directive !== -1) {
        fail(
            start + 1 + directive,
            'a twoslash directive belongs in a twoslash comment above the block'
        );
    }
    return {
        language,
        fence,
        start,
        end,
        twoslash,
        indent: /^\s*/v.exec(fence)![0],
        lines: content,
    };
};

/**
 * The fenced code blocks of a Markdown file, each with the twoslash comment above it.
 *
 * A twoslash comment is exactly these lines, above a TypeScript fence (blank lines between are fine), and indented like
 * it (in a list item, say):
 *
 * ```md
 * <!-- twoslash
 * declare const container: Container;
 * // @errors: 2554
 * -->
 * ```
 *
 * Twoslash directives (`// ---cut---`, `// @errors`, `// @noErrors`...) belong in the comment: in a TypeScript block,
 * GitHub would show them.
 *
 * @param markdown - the file's content
 * @param fileName - the file, for errors
 * @returns each code block, in order
 * @throws {MarkdownError} on a malformed twoslash comment, a twoslash directive in a TypeScript block, a TypeScript block
 * labelled another way or in a blockquote, or a code block never closed
 */
export const parseMarkdown = (markdown: string, fileName: string): CodeBlock[] => {
    const lines = markdown.split('\n');
    const fail: Fail = (index, reason) => {
        throw new MarkdownError(`${fileName}:${index + 1}: ${reason}`);
    };
    const blocks: CodeBlock[] = [];
    let index = 0;
    while (index < lines.length) {
        const twoslash = readComment(lines, index, fail);
        const block = readBlock(lines, twoslash?.fence ?? index, twoslash?.comment, fail);
        if (block) {
            blocks.push(block);
            index = block.end;
        }
        index++;
    }
    return blocks;
};
