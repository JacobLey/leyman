import type { CodeBlock, MarkdownError } from './markdown.js';
import Path from 'node:path';
import ts from 'typescript';
import { parseMarkdown, typescriptLanguages } from './markdown.js';

/**
 * The files of a package whose examples are compiled, where they exist: its README, and its upgrade notes.
 */
export const packageDocuments: readonly string[] = ['README.md', 'UPGRADING.md'];

/**
 * Strict settings a consumer is likely to have, so an example that compiles here compiles for them. The docs site's
 * (`docs/tsconfig.twoslash.json` in leyman), plus `noUncheckedIndexedAccess`.
 *
 * No `types`: an example that uses Node.js globals says so, with `/// <reference types="node" />` in its setup.
 */
export const compilerOptions: Readonly<ts.CompilerOptions> = {
    exactOptionalPropertyTypes: true,
    lib: ['lib.esnext.d.ts', 'lib.dom.d.ts'],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    noUncheckedIndexedAccess: true,
    // Only an example's own files are checked, and this would skip the `.d.ts` files among them
    skipLibCheck: false,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: [],
    verbatimModuleSyntax: true,
};

/**
 * What a block's twoslash comment asks of its errors.
 */
type Expectation =
    | { readonly kind: 'errors'; readonly codes: readonly number[] }
    | { readonly kind: 'ignored' }
    | { readonly kind: 'none' };

/**
 * A line of a virtual file, and the index of the README's line it is from.
 */
interface SourceLine {
    readonly text: string;
    readonly index: number;
}

/**
 * A file of an example.
 */
interface VirtualFile {
    readonly name: string;
    readonly lines: SourceLine[];
}

/**
 * A TypeScript block, as a program of its own.
 */
interface Example {
    readonly block: CodeBlock;
    readonly expectation: Expectation;
    /**
     * Absolute path of each file, to its content. The last is the block's own.
     */
    readonly files: ReadonlyMap<string, VirtualFile>;
}

/**
 * The result of checking a README.
 */
export interface ReadmeResult {
    /**
     * How many TypeScript blocks it has.
     */
    readonly checked: number;
    /**
     * How many of those opt out with `// @noErrors`.
     */
    readonly ignored: number;
    /**
     * Each problem found, located by the README's line and column. None when every block compiles as expected.
     */
    readonly problems: readonly string[];
}

/**
 * Names a line of the README, and a column of it.
 */
type Location = (index: number, character?: number) => string;

// `// @word` or `// @word: value` (trimmed), but not a TypeScript comment directive such as `// @ts-expect-error`
const directivePattern = /^\/\/\s*@(?!ts-)(?<name>\w+)(?::(?<value>.*))?$/v;
// A TypeScript file beside the block's, or in a directory under it: no part may start with `.`, so none is `..`
const fileNamePattern = /^(?:[\w\-][\w\-.]*\/)*[\w\-][\w\-.]*\.(?:d\.)?[cm]?ts$/v;

/**
 * The expectation a directive sets, or the problem with it.
 *
 * @param name - the directive's name
 * @param value - what follows its `:`, if anything
 * @returns the expectation, or the problem with it
 */
const readExpectation = (name: string, value: string | undefined): string | Expectation => {
    if (value === undefined && name === 'noErrors') {
        return { kind: 'ignored' };
    }
    if (name === 'errors' && /^\d+(?: \d+)*$/v.test(value ?? '')) {
        return { kind: 'errors', codes: value!.split(' ').map(Number) };
    }
    return 'readme-typecheck reads only "// @errors: <codes>", "// @noErrors" and "// @filename: <name>"';
};

/**
 * A TypeScript block as a program of its own: the files its twoslash comment splits into with `// @filename`, the
 * last holding the block, and what its directives expect.
 *
 * @param block - a TypeScript block of the README
 * @param directory - the directory its files are in
 * @param location - names a line of the README
 * @returns the example, or the problem with its twoslash comment
 */
const toExample = (block: CodeBlock, directory: string, location: Location): string | Example => {
    const unindent = (line: string): string =>
        line.startsWith(block.indent) ? line.slice(block.indent.length) : line.trimStart();
    let expectation: Expectation = { kind: 'none' };
    const files: VirtualFile[] = [{ name: 'index.ts', lines: [] }];
    const setup = (block.twoslash?.lines ?? []).map((text, offset) => ({
        text: unindent(text),
        index: block.twoslash!.start + 1 + offset,
    }));
    for (const line of setup) {
        const trimmed = line.text.trim();
        const where = location(line.index);
        if (/^\/\/\s*-{3}cut/v.test(trimmed)) {
            return `${where}: a twoslash comment is all hidden, so it needs no // ---cut---`;
        }
        const { name, value } = directivePattern.exec(trimmed)?.groups ?? {};
        if (name === undefined) {
            files.at(-1)!.lines.push(line);
        } else if (name === 'filename' && fileNamePattern.test(value?.trim() ?? '')) {
            files.push({ name: value!.trim(), lines: [] });
        } else if (expectation.kind === 'none') {
            const read = readExpectation(name, value?.trim());
            if (typeof read === 'string') {
                return `${where}: ${read}, not ${trimmed}`;
            }
            expectation = read;
        } else {
            return `${where}: a block takes one @errors or @noErrors`;
        }
    }
    // `export {}` makes the block a module, so it can't collide with the libraries' globals
    files.at(-1)!.lines.push(
        ...block.lines.map((text, offset) => ({
            text: unindent(text),
            index: block.start + 1 + offset,
        })),
        { text: 'export {};', index: block.end }
    );
    const used = files.filter((file, index) => file.lines.length > 0 || index > 0);
    return {
        block,
        expectation,
        files: new Map(used.map(file => [Path.join(directory, file.name), file])),
    };
};

/**
 * What is wrong with an example once compiled.
 *
 * @param example - its files, and the block they are from
 * @param compile - makes the program of the files
 * @param location - names a line of the README
 * @returns each problem, none when it compiles as its directives expect
 */
const exampleProblems = (
    { block, expectation, files }: Example,
    compile: (fileNames: readonly string[]) => ts.Program,
    location: Location
): string[] => {
    if (expectation.kind === 'ignored') {
        return [];
    }
    const program = compile(files.keys().toArray());
    const errors = [...files].flatMap(([fileName, { lines }]) => {
        const sourceFile = program.getSourceFile(fileName)!;
        return [
            ...program.getSyntacticDiagnostics(sourceFile),
            ...program.getSemanticDiagnostics(sourceFile),
        ]
            .filter(({ category }) => category === ts.DiagnosticCategory.Error)
            .map(({ start = 0, code, messageText }) => {
                const { line, character } = sourceFile.getLineAndCharacterOfPosition(start);
                const message = ts.flattenDiagnosticMessageText(messageText, '\n    ');
                return {
                    code,
                    text: `${location(lines[line]!.index, block.indent.length + character)} - error TS${code}: ${message}`,
                };
            });
    });
    const formatted = errors.map(({ text }) => text);
    if (expectation.kind === 'none') {
        return formatted;
    }
    const raised = new Set(errors.map(({ code }) => code));
    const expected = new Set(expectation.codes);
    if (raised.symmetricDifference(expected).size === 0) {
        return [];
    }
    const got = raised.size === 0 ? 'none' : [...raised].join(' ');
    return [
        [
            `${location(block.start)}: expected errors ${[...expected].join(' ')}, got ${got}`,
            ...formatted.map(line => `    ${line}`),
        ].join('\n'),
    ];
};

/**
 * Type-checks every TypeScript block (`ts` or `typescript`) of a package's README, or another Markdown file, each a program of its own, against
 * the package's own built types: an `import ... from '<package>'` resolves through the package's `exports`, as a
 * consumer's would, and any other import from the package's `node_modules`.
 *
 * A twoslash comment right above a block (see {@link parseMarkdown}) holds setup compiled before it, such as
 * declarations of names the reader owns (`declare const db: Database;`), and these twoslash directives:
 *
 * - `// @errors: 2304 2322`: the block must fail with exactly these error codes, for an example of a mistake.
 * - `// @noErrors`: the block isn't checked, for code that can't compile (pseudo-code).
 * - `// @filename: <name>`: the lines after it are another file, beside the block or in a directory under it
 *   (`helpers/database.ts`), such as a `.d.ts` declaring a module.
 *   The block is part of the last.
 *
 * A block takes at most one of `@errors` and `@noErrors`.
 *
 * @param params - what to check
 * @param params.packageRoot - the package's directory, holding its `package.json`
 * @param params.readme - the README's path, relative to the package
 * @returns the number of blocks and each problem, including the README breaking the rules of twoslash comments
 */
export const checkReadme = ({
    packageRoot,
    readme,
}: {
    readonly packageRoot: string;
    readonly readme: string;
}): ReadmeResult => {
    const readmePath = Path.resolve(packageRoot, readme);
    const host = ts.createCompilerHost(compilerOptions, true);
    const markdown = host.readFile(readmePath);
    if (markdown === undefined) {
        return { checked: 0, ignored: 0, problems: [`${readme}: not found`] };
    }
    let blocks: CodeBlock[];
    try {
        blocks = parseMarkdown(markdown, readme);
    } catch (error) {
        // The only error parseMarkdown throws
        return { checked: 0, ignored: 0, problems: [(error as MarkdownError).message] };
    }
    const location: Location = (index, character = 0) => `${readme}:${index + 1}:${character + 1}`;

    // Inside the package, so its own name resolves to it through `exports`. A directory per block keeps their files apart
    const virtualRoot = Path.join(Path.dirname(readmePath), '__readme-typecheck__');
    const results = blocks
        .filter(({ language }) => typescriptLanguages.has(language))
        .map(block =>
            toExample(block, Path.join(virtualRoot, `line-${block.start + 1}`), location)
        );
    const examples = results.filter(result => typeof result !== 'string');
    const problems = results.filter(result => typeof result === 'string');

    const virtualFiles = new Map(
        examples.flatMap(({ files }) =>
            [...files].map(([fileName, { lines }]) => [
                fileName,
                lines.map(({ text }) => text).join('\n'),
            ])
        )
    );
    // Each block compiles alone, sharing what is parsed once: the libraries and the package's types
    const parsed = new Map<string, ts.SourceFile | undefined>();
    const compilerHost: ts.CompilerHost = {
        ...host,
        directoryExists: directoryName =>
            directoryName.startsWith(virtualRoot) || host.directoryExists!(directoryName),
        fileExists: fileName => virtualFiles.has(fileName) || host.fileExists(fileName),
        readFile: fileName => virtualFiles.get(fileName) ?? host.readFile(fileName),
        getSourceFile: (fileName, languageVersion) => {
            const virtual = virtualFiles.get(fileName);
            if (virtual !== undefined) {
                return ts.createSourceFile(fileName, virtual, languageVersion, true);
            }
            if (!parsed.has(fileName)) {
                parsed.set(fileName, host.getSourceFile(fileName, languageVersion));
            }
            return parsed.get(fileName);
        },
    };
    const compile = (fileNames: readonly string[]): ts.Program =>
        ts.createProgram(fileNames, compilerOptions, compilerHost);
    problems.push(...examples.flatMap(example => exampleProblems(example, compile, location)));
    return {
        checked: examples.length,
        ignored: examples.filter(({ expectation }) => expectation.kind === 'ignored').length,
        problems,
    };
};
