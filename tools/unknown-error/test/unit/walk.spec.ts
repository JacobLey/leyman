import type { Context } from 'mocha';
import type { ErrorNode } from 'unknown-error';
import { runInNewContext } from 'node:vm';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { afterEach, beforeEach, suite, test } from 'mocha-chain';
import { formatError, NonError, walkErrors } from 'unknown-error';
import {
    packageFrames,
    removeIsError,
    restoreIsError,
    revokedArray,
    StubErrorEvent,
    withStack,
} from './helpers.js';

/**
 * Walks a value, keeping only what each test asserts on.
 *
 * @param value - root of the walk
 * @returns one `relation:depth:message` string per node
 */
const summarize = (value: unknown): string[] =>
    [...walkErrors(value)].map(
        ({ depth, error, relation }) => `${relation}:${depth}:${error.message}`
    );

/**
 * Builds a chain of causes, without capturing stacks: no test reads them, and capturing one per error made the
 * deepest chain slow enough to time out on a busy CI runner.
 *
 * @param length - how many errors wrap the leaf
 * @returns the outermost error
 */
/* eslint-disable unicorn/no-nonstandard-builtin-properties -- V8's stackTraceLimit; the tests run on Node.js */
const chain = (length: number): Error => {
    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 0;
    try {
        let error = new Error('leaf');
        for (let i = length - 1; i >= 0; i--) {
            error = new Error(`e${i}`, { cause: error });
        }
        return error;
    } finally {
        Error.stackTraceLimit = stackTraceLimit;
    }
};
/* eslint-enable unicorn/no-nonstandard-builtin-properties */

suite('walk', () => {
    suite('walkErrors', () => {
        test('Yields ErrorNodes', () => {
            expectTypeOf(walkErrors).returns.toEqualTypeOf<Generator<ErrorNode, void, undefined>>();
        });

        test('Yields the root alone when it has no cause', () => {
            const error = new Error('root');
            expect([...walkErrors(error)]).to.deep.equal([
                { error, depth: 0, relation: 'root', truncated: false },
            ]);
        });

        test('Follows the cause chain', () => {
            expect(summarize(chain(2))).to.deep.equal(['root:0:e0', 'cause:1:e1', 'cause:2:leaf']);
        });

        test('Converts causes that are not Errors', () => {
            const [, cause] = walkErrors(new Error('top', { cause: 'inner' }));
            expect(cause?.error).to.be.instanceOf(NonError);
            expect(cause?.error.message).to.equal('inner');
        });

        test('Includes an undefined cause', () => {
            expect(summarize(new Error('top', { cause: undefined }))).to.deep.equal([
                'root:0:top',
                'cause:1:undefined',
            ]);
        });

        test('Follows causes from another realm', () => {
            const cause: unknown = runInNewContext('new TypeError("x")');
            expect(summarize(new Error('top', { cause }))).to.deep.equal([
                'root:0:top',
                'cause:1:x',
            ]);
        });

        test('Follows the cause of error-like objects', () => {
            expect(summarize({ message: 'outer', cause: { message: 'inner' } })).to.deep.equal([
                'root:0:outer',
                'cause:1:inner',
            ]);
        });

        test('Visits AggregateError entries after the cause, in order', () => {
            const error = new AggregateError(
                [new Error('a'), 'b', new AggregateError([new Error('c')], 'nested')],
                'all',
                { cause: new Error('why') }
            );
            expect(summarize(error)).to.deep.equal([
                'root:0:all',
                'cause:1:why',
                'aggregate:1:a',
                'aggregate:1:b',
                'aggregate:1:nested',
                'aggregate:2:c',
            ]);
        });

        test('Ignores an errors property that is not an array', () => {
            const error = Object.assign(new Error('top'), { errors: 'not an array' });
            expect(summarize(error)).to.deep.equal(['root:0:top']);
        });

        test('Survives an errors property that throws when inspected', () => {
            const error = Object.assign(new Error('top'), { errors: revokedArray() });
            expect(summarize(error)).to.deep.equal(['root:0:top']);
        });

        test('Visits an ErrorEvent and its Error once', () => {
            const error = new Error('boom');
            const event = new StubErrorEvent('Uncaught Error: boom', error);
            expect(summarize(new AggregateError([error, event, event], 'all'))).to.deep.equal([
                'root:0:all',
                'aggregate:1:boom',
            ]);
        });

        test('Ends circular cause chains', () => {
            const a = new Error('a');
            const b = new Error('b', { cause: a });
            Object.defineProperty(a, 'cause', { value: b });
            expect(summarize(a)).to.deep.equal(['root:0:a', 'cause:1:b']);
        });

        test('Visits the same primitive each time it appears', () => {
            expect(summarize(new AggregateError(['same', 'same'], 'all'))).to.deep.equal([
                'root:0:all',
                'aggregate:1:same',
                'aggregate:1:same',
            ]);
        });

        test('Stops at maxDepth and marks where it stopped', () => {
            const nodes = [...walkErrors(chain(5), { maxDepth: 2 })];
            expect(nodes.map(node => [node.depth, node.truncated])).to.deep.equal([
                [0, false],
                [1, false],
                [2, true],
            ]);
        });

        test('Does not mark a leaf at maxDepth as truncated', () => {
            const nodes = [...walkErrors(chain(2), { maxDepth: 2 })];
            expect(nodes.at(-1)?.truncated).to.equal(false);
        });

        test('Defaults maxDepth to 32', () => {
            const nodes = [...walkErrors(chain(100))];
            expect(nodes).to.have.length(33);
            expect(nodes.at(-1)?.truncated).to.equal(true);
        });

        test('Walks chains too deep to recurse through', function (this: Context) {
            // Tens of milliseconds alone, but a full CI run shares a small runner with every other suite
            this.timeout(10_000);
            // Node's default stack overflows between 10,000 and 20,000 plain recursive calls
            const nodes = [...walkErrors(chain(50_000), { maxDepth: Number.POSITIVE_INFINITY })];
            expect(nodes).to.have.length(50_001);
        });

        test('Visits more errors than a function call takes arguments', () => {
            const errors = Array.from({ length: 200_000 }, () => 'same');
            expect(walkErrors({ errors, message: 'all' }).take(3).toArray()).to.have.length(3);
        });

        suite('With more errors than one walk visits', () => {
            const errors = Array.from({ length: 100_001 }, (_, i) => i);

            test('Visits the first of them, and marks their parent', () => {
                const nodes = [...walkErrors({ errors, message: 'all' })];
                expect(nodes).to.have.length(100_001);
                expect(nodes[0]?.truncated).to.equal(true);
                expect(nodes.at(-1)?.error.message).to.equal('99999');
            });

            test('Counts the errors of every error in the walk', () => {
                const nodes = [
                    ...walkErrors({
                        errors: [
                            { message: 'first', errors: errors.slice(0, 60_000) },
                            { message: 'second', errors: errors.slice(0, 60_000) },
                        ],
                        message: 'all',
                    }),
                ];
                expect(nodes).to.have.length(100_001);
                expect(
                    nodes.filter(({ truncated }) => truncated).map(({ error }) => error.message)
                ).to.deep.equal(['second']);
            });

            test('Still visits causes', () => {
                const nodes = walkErrors({
                    cause: { cause: 'inner', message: 'outer' },
                    message: 'all',
                    errors,
                });
                expect(
                    nodes
                        .take(3)
                        .map(({ error }) => error.message)
                        .toArray()
                ).to.deep.equal(['all', 'outer', 'inner']);
            });
        });

        test('Ends when each error makes up more errors', () => {
            const endless = (): object => ({
                get errors(): object[] {
                    return [endless(), endless()];
                },
                message: 'more',
            });
            const nodes = [...walkErrors(endless(), { maxDepth: Number.POSITIVE_INFINITY })];
            expect(nodes).to.have.length(100_001);
        });

        test('Starts the stack of a converted cause at the caller', () => {
            const [, cause] = walkErrors({ message: 'outer', cause: { message: 'inner' } });
            expect(cause?.error.stack).to.include('walk.spec');
            expect(packageFrames(cause?.error.stack)).to.deep.equal([]);
        });
    });

    suite('formatError', () => {
        /**
         * Width of each line's leading spaces.
         *
         * @param text - formatted output
         * @returns the indent of each line
         */
        const indents = (text: string): number[] =>
            text.split('\n').map(line => line.length - line.trimStart().length);

        /**
         * Builds an error whose stack is only its header, so tests don't depend on stack frames.
         *
         * @param message - error message
         * @param options - Error options
         * @returns the error
         */
        const frameless = (message: string, options?: ErrorOptions): Error =>
            withStack(new Error(message, options), `Error: ${message}`);

        test('Prints the stack of the root', () => {
            const error = new Error('root');
            expect(formatError(error)).to.equal(error.stack);
        });

        test('Indents causes under their parent', () => {
            const error = frameless('outer', { cause: frameless('middle', { cause: 'inner' }) });
            expect(formatError(error).split('\n').slice(0, 3)).to.deep.equal([
                'Error: outer',
                '    Caused by: Error: middle',
                '        Caused by: NonError: inner',
            ]);
        });

        test('Lists AggregateError entries', () => {
            const error = withStack(
                new AggregateError([frameless('a'), frameless('b')], 'all'),
                'AggregateError: all'
            );
            expect(formatError(error)).to.equal(
                ['AggregateError: all', '    - Error: a', '    - Error: b'].join('\n')
            );
        });

        test('Indents every line of a stack', () => {
            const cause = withStack(new Error('inner'), 'Error: inner\n    at frame (file.js:1:1)');
            expect(formatError(frameless('outer', { cause }))).to.equal(
                [
                    'Error: outer',
                    '    Caused by: Error: inner',
                    '        at frame (file.js:1:1)',
                ].join('\n')
            );
        });

        test('Adds the header to stacks without one, as in Firefox and Safari', () => {
            const error = withStack(new Error('m'), 'frame@file.js:1:1');
            expect(formatError(error)).to.equal('Error: m\nframe@file.js:1:1');
        });

        test('Prints the name above a stack without one, for an error without a message', () => {
            // eslint-disable-next-line unicorn/error-message -- What's under test
            expect(formatError(withStack(new Error(), 'frame@file:1:1'))).to.equal(
                'Error\nframe@file:1:1'
            );
        });

        test('Prints one header for an error that names itself in its constructor', () => {
            class HttpError extends Error {
                public constructor(message: string, options?: ErrorOptions) {
                    super(message, options);
                    this.name = 'HttpError';
                }
            }
            const lines = formatError(new HttpError('Not found')).split('\n');
            expect(lines.filter(line => !line.startsWith('    at '))).to.deep.equal([
                'HttpError: Not found',
            ]);
        });

        test('Replaces the name of a stack from before the error was named', () => {
            const error = withStack(new Error('two\nlines'), 'Error: two\nlines\n    at frame');
            error.name = 'HttpError';
            expect(formatError(error)).to.equal('HttpError: two\nlines\n    at frame');
        });

        test("Keeps what a stack adds to the name, as Node.js's own errors do", () => {
            const stack = 'TypeError [ERR_INVALID_ARG_TYPE]: m\n    at frame';
            expect(formatError(withStack(new TypeError('m'), stack))).to.equal(stack);
        });

        test('Adds the header to a stack that has the message only further down', () => {
            const error = withStack(new Error('m'), 'frame@file.js:1:1\nError: m');
            expect(formatError(error)).to.equal('Error: m\nframe@file.js:1:1\nError: m');
        });

        test('Prints a stack with more lines than a function call takes arguments', () => {
            const stack = `Error: m${'\n'.repeat(200_000)}`;
            expect(formatError(withStack(new Error('m'), stack))).to.equal(stack);
        });

        test('Prints the code of each error that has one', () => {
            const cause = Object.assign(frameless('inner'), { code: 404 });
            const error = withStack(
                Object.assign(new Error('outer', { cause }), { code: 'E_"QUOTED"' }),
                'Error: outer\n    at frame'
            );
            expect(formatError(error)).to.equal(
                [
                    'Error: outer',
                    '    at frame',
                    String.raw`    code: "E_\"QUOTED\""`,
                    '    Caused by: Error: inner',
                    '        code: 404',
                ].join('\n')
            );
        });

        test('Prints the code of an error-like object', () => {
            const value = { code: 'E_CODE', message: 'm', stack: 'Error: m' };
            expect(formatError(value)).to.equal('Error: m\n    code: "E_CODE"');
        });

        test('Leaves out a code that is inherited, unreadable or neither a string nor a number', () => {
            // As a DOMException has a legacy `code` on its prototype
            const inherited = Object.setPrototypeOf(
                frameless('m'),
                Object.create(Error.prototype, { code: { value: 20 } }) as object
            ) as Error;
            const unreadable = Object.defineProperty(frameless('m'), 'code', {
                get: () => {
                    throw new Error('getter');
                },
            });
            for (const error of [
                inherited,
                unreadable,
                Object.assign(frameless('m'), { code: undefined }),
                Object.assign(frameless('m'), { code: { nested: 1 } }),
            ]) {
                expect(formatError(error)).to.equal('Error: m');
            }
        });

        suite('Without Error.isError', () => {
            beforeEach(() => {
                removeIsError();
            });

            afterEach(() => {
                restoreIsError();
            });

            test('Survives a Proxy around an Error that throws when its keys are inspected', () => {
                const error = new Proxy(frameless('m'), {
                    getOwnPropertyDescriptor: () => {
                        throw new Error('hostile');
                    },
                });
                expect(formatError(error)).to.equal('Error: m');
            });
        });

        test('Notes where errors were left out', () => {
            const errors = Array.from({ length: 100_001 }, () => frameless('same'));
            const error = Object.assign(frameless('all'), { errors });
            expect(formatError(error).split('\n', 3)).to.deep.equal([
                'Error: all',
                '    … more errors omitted (a walk visits 100000)',
                '    - Error: same',
            ]);
        });

        test('Prints just the header when there is no stack', () => {
            const error = withStack(new Error('m'), '');
            expect(formatError(error)).to.equal('Error: m');
        });

        test('Prints just the name when the message is empty', () => {
            const error = withStack(new Error('m'), undefined);
            Object.defineProperty(error, 'message', { value: '' });
            expect(formatError(error)).to.equal('Error');
        });

        test('Stringifies a name that is not a string', () => {
            const error = withStack(new Error('m'), '');
            Object.defineProperty(error, 'name', { value: 7 });
            expect(formatError(error)).to.equal('7: m');
        });

        test('Stops indenting below 32 levels', () => {
            const lines = indents(formatError(chain(40), { maxDepth: Number.POSITIVE_INFINITY }));
            expect(lines.slice(30)).to.deep.equal(
                Array.from({ length: 11 }, (_, i) => 4 * Math.min(30 + i, 32))
            );
        });

        test('Formats chains too deep to indent in full', function (this: Context) {
            // A fraction of a second alone, but a full CI run shares a small runner with every other suite
            this.timeout(10_000);
            const depth = 100_000;
            const output = formatError(chain(depth), { maxDepth: Number.POSITIVE_INFINITY });
            // Each line holds at most the capped indent, a label and an `Error: e99999` header
            const longestLine = 4 * 32 + 'Caused by: Error: e99999'.length;
            expect(output.length).to.be.at.most((depth + 1) * (longestLine + 1));
        });

        test('Starts the stack of a converted value at the caller', () => {
            const output = formatError({ message: 'outer' });
            expect(output).to.include('walk.spec');
            expect(packageFrames(output)).to.deep.equal([]);
        });

        test('Notes where maxDepth cut the chain', () => {
            const error = frameless('outer', { cause: frameless('inner', { cause: 'deeper' }) });
            expect(formatError(error, { maxDepth: 1 })).to.equal(
                [
                    'Error: outer',
                    '    Caused by: Error: inner',
                    '        … more causes omitted (maxDepth: 1)',
                ].join('\n')
            );
        });
    });
});
