import type { Suite } from 'mocha';
import { readdir } from 'node:fs/promises';
import Path from 'node:path';
import ts from 'typescript';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const packageDirectory = Path.join(import.meta.dirname, '../..');

/**
 * Both formatters are optional peers: a project may install either one alone.
 */
const optionalPeers = ['@biomejs/biome', 'prettier'];

/**
 * Whether an import names an optional peer, or a path inside one.
 *
 * @param specifier - module specifier
 * @returns true for an optional peer
 */
const isOptionalPeer = (specifier: string): boolean =>
    optionalPeers.some(peer => specifier === peer || specifier.startsWith(`${peer}/`));

suite('Published declarations', function (this: Suite) {
    // TypeScript 6 loads Node.js's types and the libraries' in JavaScript, about a second on an idle machine
    this.timeout(30_000);

    test('Type-check without the optional peers installed', async () => {
        const dist = Path.join(packageDirectory, 'dist');
        const files = await readdir(dist, { recursive: true });
        const declarations = files
            .filter(file => file.endsWith('.d.ts'))
            .map(file => Path.join(dist, file));
        const options: ts.CompilerOptions = {
            module: ts.ModuleKind.NodeNext,
            moduleResolution: ts.ModuleResolutionKind.NodeNext,
            noEmit: true,
            skipLibCheck: false,
            strict: true,
            target: ts.ScriptTarget.ESNext,
            typeRoots: [Path.join(packageDirectory, 'node_modules/@types')],
            types: ['node'],
        };
        const host = ts.createCompilerHost(options);
        // As if neither peer were installed: importing one fails with "Cannot find module"
        host.resolveModuleNameLiterals = (
            literals,
            containingFile,
            redirect,
            compilerOptions,
            file
        ) =>
            literals.map(literal =>
                isOptionalPeer(literal.text)
                    ? { resolvedModule: undefined }
                    : ts.resolveModuleName(
                          literal.text,
                          containingFile,
                          compilerOptions,
                          host,
                          undefined,
                          redirect,
                          ts.getModeForUsageLocation(file, literal, compilerOptions)
                      )
            );

        const program = ts.createProgram(declarations, options, host);

        expect(
            ts.formatDiagnostics(
                // Of these files alone: checking Node.js's and the libraries' own takes several times as long
                program
                    .getSourceFiles()
                    .filter(({ fileName }) => declarations.includes(fileName))
                    .flatMap(file => ts.getPreEmitDiagnostics(program, file)),
                {
                    getCanonicalFileName: fileName => fileName,
                    getCurrentDirectory: () => packageDirectory,
                    getNewLine: () => '\n',
                }
            )
        ).to.equal('');
    });
});
