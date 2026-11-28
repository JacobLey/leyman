import type { Rule } from 'eslint';

type Node = Rule.Node;

/**
 * Names a test is registered by: Mocha's and Vitest's, and the chain methods of mocha-chain and
 * vitest-chain (`withDb.test(...)`), which register a test under the same names.
 */
const testNames: ReadonlySet<string> = new Set(['it', 'specify', 'test', 'xit']);

/**
 * Members of a test registrar that register a test too, e.g. `test.only(...)`.
 */
const modifiers: ReadonlySet<string> = new Set(['only', 'skip']);

const functionTypes: ReadonlySet<string> = new Set([
    'ArrowFunctionExpression',
    'FunctionDeclaration',
    'FunctionExpression',
]);

/**
 * Whether a callee registers a test: a test name (`test`), a member of that name on anything
 * (`withDb.test`, so a chain returned by a fixture counts too), or one of those with a modifier
 * (`test.only`).
 *
 * Matched by name, not by import or type: a chain is a value returned from a hook or a helper,
 * so no import can say it is one, and the rule then needs no type information.
 *
 * @param callee - callee of a call expression
 * @returns true if calling it registers a test
 */
const isTestRegistrar = (callee: Node): boolean => {
    if (callee.type === 'Identifier') {
        return testNames.has(callee.name);
    }
    if (
        callee.type !== 'MemberExpression' ||
        callee.computed ||
        callee.property.type !== 'Identifier'
    ) {
        return false;
    }
    const { name } = callee.property;
    return testNames.has(name) || (modifiers.has(name) && isTestRegistrar(callee.object as Node));
};

/**
 * Whether code inside `fn` runs as part of a test: `fn` is the body passed to a test registrar
 * (any argument after the title, as Vitest also takes options or a timeout), or is called
 * immediately inside such code.
 *
 * @param fn - function node
 * @returns true if `fn` runs as part of a test
 */
const isTestCode = (fn: Node): boolean => {
    const { parent } = fn;
    if (parent?.type !== 'CallExpression') {
        return false;
    }
    if (parent.callee === fn) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- The two recurse into each other
        return isInTest(parent);
    }
    return (
        (parent.arguments as readonly unknown[]).indexOf(fn) > 0 &&
        isTestRegistrar(parent.callee as Node)
    );
};

/**
 * Whether `node` runs as part of a test: its innermost enclosing function is test code.
 *
 * Functions defined in a test (a fake passed to a stub, a request handler, a callback to `.map`)
 * are not checked: they stand in for code the test drives, which branches on its inputs as real
 * code does. This follows eslint-plugin-vitest, which only checks the test's own body
 * (https://github.com/vitest-dev/eslint-plugin-vitest/blob/c5df1054a25044a7ca5baf07461b7aee1f15f5f2/src/rules/no-conditional-in-test.ts#L24-L37),
 * and deviates from eslint-plugin-jest, which checks everything inside the test call
 * (https://github.com/jest-community/eslint-plugin-jest/blob/d8f7eceae9bc5c74d48d6e73401f4fe25c5e18c2/src/rules/no-conditional-in-test.ts#L32-L52).
 * Unlike eslint-plugin-vitest, it checks the whole body, not only the statements at its top level.
 *
 * @param node - node to check
 * @returns true if inside a test's own code
 */
const isInTest = (node: Node): boolean => {
    for (let { parent } = node; parent; { parent } = parent) {
        if (functionTypes.has(parent.type)) {
            return isTestCode(parent);
        }
    }
    return false;
};

/**
 * Report branches in a test's own code: `if`, `switch`, conditional expressions and `catch`.
 *
 * A test that branches runs only one of its paths, and doesn't say which: a path that stops being
 * taken passes silently. A `catch` is a branch too, taken only when something throws, so a test
 * that catches the error it expects passes when nothing throws, unless it also checks for that.
 *
 * `try`/`finally` is allowed: it cleans up on every path. Logical expressions (`&&`, `||`, `??`)
 * are allowed, unlike eslint-plugin-jest's rule (linked on `isInTest`): tests use them for values
 * (`a ?? {}`, a computed boolean), not to choose which code runs.
 */
export const noConditionalInTest: Rule.RuleModule = {
    meta: {
        type: 'problem',
        docs: {
            description: 'Disallow branches (`if`, `switch`, `?:`, `catch`) in a test body',
        },
        messages: {
            conditional:
                'A test runs one path, so has no `{{ kind }}`. Split it into a test per case (a loop may register them), narrow a type with chai’s `assert` (e.g. `assert.instanceOf`), or move setup into a hook or a helper.',
            catch: 'A test asserts the error it expects, rather than catching it. Use `expect(() => ...).to.throw(...)`, or `await expect(promise).to.be.rejectedWith(...)`, which resolves to the error.',
        },
        schema: [],
    },
    create: context => {
        const reportConditional = (node: Node, kind: string): void => {
            if (isInTest(node)) {
                context.report({ node, messageId: 'conditional', data: { kind } });
            }
        };

        return {
            CatchClause(node) {
                if (isInTest(node)) {
                    context.report({ node, messageId: 'catch' });
                }
            },
            ConditionalExpression(node) {
                reportConditional(node, '?:');
            },
            IfStatement(node) {
                reportConditional(node, 'if');
            },
            SwitchStatement(node) {
                reportConditional(node, 'switch');
            },
        };
    },
};
