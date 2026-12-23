// eslint-disable-next-line import-x/no-extraneous-dependencies -- Its types are only used inside this file, so the published declarations don't need them
import type ts from 'typescript';
import { createRequire } from 'node:module';

/**
 * Another module a file loads or reads types from.
 */
export interface Reference {
    readonly specifier: string;
    /**
     * 1-based.
     */
    readonly line: number;
}

/**
 * What a file refers to.
 */
export interface References {
    readonly references: readonly Reference[];
    /**
     * Modules it declares itself, with `declare module 'name'`, which may be a pattern (`*.css`).
     */
    readonly ambientModules: readonly string[];
}

/**
 * The TypeScript that Are The Types Wrong reads the package with, to parse the published files. `tsc` can't be used:
 * TypeScript 7 has no JavaScript API.
 */
const typescript = createRequire(import.meta.resolve('@arethetypeswrong/core'))(
    'typescript'
) as typeof ts;

/**
 * Whether a file is a declaration file, `app.d.css.ts` (for `app.css`) included.
 *
 * @param file - path
 * @returns true for a declaration file
 */
export const isDeclaration = (file: string): boolean => /\.d\.(?:[^.\/]+\.)?[cm]?ts$/v.test(file);

const literalText = (node: ts.Node | undefined): string | null =>
    node !== undefined && typescript.isStringLiteralLike(node) ? node.text : null;

/**
 * Whether a call is one method of a promise that handles its failure: `.catch(...)`, or `.then(..., ...)`.
 *
 * @param node - call
 * @returns true if so
 */
const isHandled = (
    node: ts.CallExpression
): node is ts.CallExpression & { expression: ts.PropertyAccessExpression } =>
    typescript.isPropertyAccessExpression(node.expression) &&
    (node.expression.name.text === 'catch' ||
        (node.expression.name.text === 'then' && node.arguments.length > 1));

/**
 * Whether `require` in a file is Node.js's: the one of a CommonJS module, or made with `createRequire()`. Bundlers write
 * modules as functions with a `require` of their own, which takes the names they gave the modules.
 *
 * @param source - parsed file
 * @returns true if calls of `require` load modules
 */
const hasNodeRequire = (source: ts.SourceFile): boolean => {
    const declarations: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
        if (
            (typescript.isParameter(node) ||
                typescript.isVariableDeclaration(node) ||
                typescript.isBindingElement(node) ||
                typescript.isFunctionDeclaration(node)) &&
            node.name !== undefined &&
            typescript.isIdentifier(node.name) &&
            node.name.text === 'require'
        ) {
            declarations.push(node);
        }
        typescript.forEachChild(node, visit);
    };
    visit(source);
    return declarations.length === 0
        ? !typescript.isExternalModule(source)
        : declarations.every(
              node =>
                  typescript.isVariableDeclaration(node) &&
                  node.initializer?.getText(source).includes('createRequire') === true
          );
};

/**
 * The module a node names, if any: an `import` or `export ... from`, `import x = require()`, `import('...')` as a type
 * or a call, or a call of `require`.
 *
 * @param node - any node
 * @param isRequire - whether `require` loads modules
 * @returns the specifier, or `null`
 */
const specifierOf = (node: ts.Node, isRequire: boolean): string | null => {
    if (typescript.isImportDeclaration(node) || typescript.isExportDeclaration(node)) {
        return literalText(node.moduleSpecifier);
    }
    if (typescript.isExternalModuleReference(node)) {
        return literalText(node.expression);
    }
    if (typescript.isImportTypeNode(node)) {
        return typescript.isLiteralTypeNode(node.argument)
            ? literalText(node.argument.literal)
            : null;
    }
    if (typescript.isCallExpression(node)) {
        const { expression } = node;
        const isLoad =
            expression.kind === typescript.SyntaxKind.ImportKeyword ||
            (isRequire && typescript.isIdentifier(expression) && expression.text === 'require');
        return isLoad ? literalText(node.arguments[0]) : null;
    }
    return null;
};

/**
 * Finds every module a published file refers to by a literal name. A module loaded in a `try` with a `catch`, or by a
 * promise with its failure handled, may be missing, so it is left out.
 *
 * @param file - path, which tells declarations from JavaScript
 * @param text - its contents
 * @returns the references in order, and the modules it declares
 */
export const findReferences = (file: string, text: string): References => {
    const source = typescript.createSourceFile(
        file,
        text,
        typescript.ScriptTarget.Latest,
        true,
        isDeclaration(file) ? typescript.ScriptKind.TS : typescript.ScriptKind.JSX
    );
    const isRequire = hasNodeRequire(source);
    const references: Reference[] = [];
    const ambientModules: string[] = [];
    const add = (specifier: string, position: number): void => {
        references.push({
            specifier,
            line: source.getLineAndCharacterOfPosition(position).line + 1,
        });
    };

    for (const { fileName, pos } of source.typeReferenceDirectives) {
        add(fileName, pos);
    }
    for (const { fileName, pos } of source.referencedFiles) {
        // Relative to the file, with or without a `./`
        add(fileName.startsWith('.') ? fileName : `./${fileName}`, pos);
    }

    const visit = (node: ts.Node, isOptional: boolean): void => {
        if (typescript.isTryStatement(node) && node.catchClause !== undefined) {
            visit(node.tryBlock, true);
            visit(node.catchClause, isOptional);
            if (node.finallyBlock !== undefined) {
                visit(node.finallyBlock, isOptional);
            }
            return;
        }
        if (typescript.isCallExpression(node) && isHandled(node)) {
            visit(node.expression.expression, true);
            for (const argument of node.arguments) {
                visit(argument, isOptional);
            }
            return;
        }
        if (typescript.isModuleDeclaration(node) && typescript.isStringLiteral(node.name)) {
            ambientModules.push(node.name.text);
        }
        const specifier = specifierOf(node, isRequire);
        if (specifier !== null && !isOptional) {
            add(specifier, node.getStart(source));
        }
        typescript.forEachChild(node, child => {
            visit(child, isOptional);
        });
    };
    visit(source, false);

    return { references, ambientModules };
};
