import Path from 'node:path';
import { GeneratedSignatureCommentStyleError } from './errors.js';

export interface CommentStyle {
    readonly start: string;
    readonly end?: string;
}

export type CommentOptions = { readonly comment: CommentStyle } | { readonly filePath: string };

const slashes = { start: '//' } as const satisfies CommentStyle;
const hash = { start: '#' } as const satisfies CommentStyle;
const block = { start: '/*', end: '*/' } as const satisfies CommentStyle;
const markup = { start: '<!--', end: '-->' } as const satisfies CommentStyle;
// MDX has no HTML comments: https://mdxjs.com/docs/what-is-mdx/#markdown
const expression = { start: '{/*', end: '*/}' } as const satisfies CommentStyle;
const dashes = { start: '--' } as const satisfies CommentStyle;

const byExtension: ReadonlyMap<string, CommentStyle> = new Map<string, CommentStyle>([
    ...[
        '.c',
        '.cc',
        '.cjs',
        '.cpp',
        '.cs',
        '.cts',
        '.dart',
        '.go',
        '.h',
        '.hpp',
        '.java',
        '.js',
        '.json5',
        '.jsonc',
        '.jsx',
        '.kt',
        '.less',
        '.mjs',
        '.mts',
        '.proto',
        '.rs',
        '.scss',
        '.swift',
        '.ts',
        '.tsx',
    ].map(ext => [ext, slashes] as const),
    ...[
        '.bash',
        '.cfg',
        '.conf',
        '.dockerfile',
        '.env',
        '.gql',
        '.graphql',
        '.hcl',
        '.ini',
        '.mk',
        '.pl',
        '.properties',
        '.py',
        '.pyi',
        '.r',
        '.rb',
        '.sh',
        '.tf',
        '.tfvars',
        '.toml',
        '.yaml',
        '.yml',
        '.zsh',
    ].map(ext => [ext, hash] as const),
    ['.css', block],
    ['.mdx', expression],
    ...['.astro', '.htm', '.html', '.md', '.svelte', '.svg', '.vue', '.xml'].map(
        ext => [ext, markup] as const
    ),
    ...['.hs', '.lua', '.sql'].map(ext => [ext, dashes] as const),
]);

// Matched on the whole file name, since these conventionally have no extension.
const byFileName: ReadonlyMap<string, CommentStyle> = new Map<string, CommentStyle>([
    ['.dockerignore', hash],
    ['.editorconfig', hash],
    ['.env', hash],
    ['.gitattributes', hash],
    ['.gitignore', hash],
    ['.npmignore', hash],
    ['.prettierignore', hash],
    ['CODEOWNERS', hash],
    ['Containerfile', hash],
    ['Dockerfile', hash],
    ['Makefile', hash],
]);

/**
 * Look up the line comment syntax for a file, based on its name.
 *
 * @param filePath - path (or name) of the file
 * @returns comment style, or `null` if unknown (or the format has no comments, like JSON)
 */
export const commentStyle = (filePath: string): CommentStyle | null => {
    const base = Path.basename(filePath);
    return (
        byFileName.get(base) ??
        byExtension.get(Path.extname(base).toLowerCase()) ??
        // E.g. `Dockerfile.dev` or `.env.local`
        byFileName.get(/^\.?[^.]*/v.exec(base)![0]) ??
        null
    );
};

export const resolveCommentStyle = (options: CommentOptions): CommentStyle => {
    if ('comment' in options) {
        return options.comment;
    }
    const style = commentStyle(options.filePath);
    if (style === null) {
        throw new GeneratedSignatureCommentStyleError(options.filePath);
    }
    return style;
};

export const renderComment = (style: CommentStyle, text: string): string =>
    style.end === undefined ? `${style.start} ${text}` : `${style.start} ${text} ${style.end}`;
