/**
 * Ajv declares a constant for every schema it compiles into standalone code, whether its code reads it or not. These
 * find those declarations and cut the unread ones, which only take up room in a generated module.
 */
import type { ValidateFunction } from 'ajv/dist/2020.js';
import type { ValueScopeName } from 'ajv/dist/compile/codegen/index.js';

/**
 * The declarations of Ajv's schema constants in the code of a validate function and of the functions its `$ref`s
 * call, by name, as Ajv writes them: `const schema31 = {...};`. Ajv writes the value of each as JSON.
 *
 * @param validate - validate function compiled with `code.source`
 * @param kind - how Ajv declares a value: `var` with `code.es5`, `const` otherwise
 * @param newline - what Ajv writes after a statement: a newline with `code.lines`, nothing otherwise
 * @returns each declaration by the constant's name
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/codegen/scope.ts#L175-L205
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/standalone/index.ts#L60-L86
 */
export const schemaDeclarations = (
    validate: Pick<ValidateFunction, 'source'>,
    kind: 'const' | 'var',
    newline: string
): Map<string, string> => {
    const declarations = new Map<string, string>();
    const seen = new Set<unknown>();
    const pending = [validate.source];
    while (pending.length > 0) {
        const source = pending.pop();
        if (source === undefined || seen.has(source)) {
            continue;
        }
        seen.add(source);
        const nameSets = Object.values(source.scopeValues) as ReadonlySet<ValueScopeName>[];
        for (const names of nameSets) {
            for (const name of names) {
                const { code, ref } = name.value!;
                if (code !== undefined && name.prefix === 'schema') {
                    declarations.set(name.str, `${kind} ${name.str} = ${String(code)};${newline}`);
                }
                // The function a `$ref` calls, which Ajv writes into the same code: as itself, or in a schema
                // environment
                if (typeof ref === 'function' && name.prefix === 'validate') {
                    pending.push((ref as Pick<ValidateFunction, 'source'>).source);
                } else if (
                    typeof ref === 'object' &&
                    (name.prefix === 'root' || name.prefix === 'wrapper')
                ) {
                    pending.push(
                        (ref as { validate?: Pick<ValidateFunction, 'source'> }).validate?.source
                    );
                }
            }
        }
    }
    return declarations;
};

/**
 * Cut the schema constants Ajv's code never reads. Ajv declares one for every schema it compiles (the root, and each
 * one a `$ref` reaches), but only reads it for some keywords and options, such as `verbose` errors.
 *
 * A declaration is only cut when its exact text occurs once in the code and its name nowhere else, so text that only
 * looks like one, such as a string holding it, is never cut, and a name that might be read is kept.
 *
 * @param code - Ajv's code
 * @param declarations - its schema constants' declarations, from {@link schemaDeclarations}
 * @returns the code without the declarations of unread constants
 */
export const removeUnreadSchemas = (
    code: string,
    declarations: ReadonlyMap<string, string>
): string => {
    let result = code;
    for (const [name, declaration] of declarations) {
        const parts = result.split(declaration);
        if (parts.length !== 2) {
            continue;
        }
        const rest = parts.join('');
        const namePattern = new RegExp(String.raw`\b${name}\b`, 'v');
        if (!namePattern.test(rest)) {
            result = rest;
        }
    }
    return result;
};
