import type { Context } from 'mocha';
import { readFile } from 'node:fs/promises';
import Path from 'node:path';
import ts from 'typescript';
import { expect } from '@leyman/expect';
import { before, suite } from 'mocha-chain';

const packageRoot = Path.resolve(import.meta.dirname, '../..');
// Inside the package, so `import ... from 'iso-crypto'` resolves to its own published types
const virtualRoot = Path.join(packageRoot, 'test', '__virtual__');

/**
 * Strict settings a consumer is likely to have, so an example that compiles here compiles for them.
 */
const compilerOptions: ts.CompilerOptions = {
    exactOptionalPropertyTypes: true,
    lib: ['lib.esnext.d.ts'],
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noEmit: true,
    noUncheckedIndexedAccess: true,
    skipLibCheck: true,
    strict: true,
    target: ts.ScriptTarget.ESNext,
    types: [],
};

interface Example {
    name: string;
    fileName: string;
    content: string;
}

/**
 * Every `ts` block of the README, with the setup from a `<!-- twoslash ... -->` comment right above it (which
 * GitHub and npm hide), as the docs site does for the pages it type-checks.
 *
 * @param readme - README text
 * @returns one virtual file per block, each its own module so their declarations don't collide
 */
const parseExamples = (readme: string): Example[] => {
    const examples: Example[] = [];
    let heading = 'README';
    let setup: string[] = [];
    let block: { kind: 'code' | 'setup'; startLine: number; lines: string[] } | null = null;

    for (const [index, line] of readme.split('\n').entries()) {
        const trimmed = line.trim();
        if (block?.kind === 'setup') {
            if (trimmed === '-->') {
                setup = block.lines;
                block = null;
            } else {
                block.lines.push(line);
            }
        } else if (block?.kind === 'code') {
            if (trimmed === '```') {
                examples.push({
                    name: `${heading} (line ${block.startLine})`,
                    fileName: Path.join(virtualRoot, `example-${examples.length}.ts`),
                    content: [...setup, ...block.lines, 'export {};', ''].join('\n'),
                });
                setup = [];
                block = null;
            } else {
                block.lines.push(line);
            }
        } else if (trimmed === '<!-- twoslash') {
            block = { kind: 'setup', startLine: index + 1, lines: [] };
        } else if (trimmed === '```ts') {
            block = { kind: 'code', startLine: index + 1, lines: [] };
        } else {
            if (line.startsWith('#')) {
                heading = line.replace(/^#+ /v, '');
            }
            // Setup applies only to the block right below it
            setup = [];
        }
    }
    return examples;
};

const examples = parseExamples(await readFile(Path.join(packageRoot, 'README.md'), 'utf8'));

suite('README', () => {
    // Parsing TypeScript's libs takes seconds, so one program checks every example, before any test
    const withDiagnostics = before(function (this: Context) {
        this.timeout(30_000);
        const virtualFiles = new Map(examples.map(({ fileName, content }) => [fileName, content]));
        const realHost = ts.createCompilerHost(compilerOptions, true);
        const host: ts.CompilerHost = {
            ...realHost,
            directoryExists: directoryName =>
                directoryName === virtualRoot || realHost.directoryExists!(directoryName),
            fileExists: fileName => virtualFiles.has(fileName) || realHost.fileExists(fileName),
            readFile: fileName => virtualFiles.get(fileName) ?? realHost.readFile(fileName),
            getSourceFile: (fileName, languageVersion) => {
                const virtual = virtualFiles.get(fileName);
                return virtual === undefined
                    ? realHost.getSourceFile(fileName, languageVersion)
                    : ts.createSourceFile(fileName, virtual, languageVersion, true);
            },
        };
        const program = ts.createProgram(virtualFiles.keys().toArray(), compilerOptions, host);
        return {
            diagnostics: new Map(
                examples.map(({ fileName }) => [
                    fileName,
                    ts
                        .getPreEmitDiagnostics(program, program.getSourceFile(fileName))
                        .map(diagnostic => ts.formatDiagnostic(diagnostic, realHost)),
                ])
            ),
        };
    });

    withDiagnostics.test('has examples', () => {
        expect(examples).to.have.length.greaterThan(0);
    });

    for (const { name, fileName } of examples) {
        withDiagnostics.test(`${name} type-checks`, ({ diagnostics }) => {
            expect(diagnostics.get(fileName)).to.deep.equal([]);
        });
    }
});
