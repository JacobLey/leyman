/**
 * Handles used outside the suite that declares their hook, run by `out-of-scope.spec.ts` in its own Mocha process.
 */
import assert from 'node:assert/strict';
import { before, beforeEach, suite } from 'mocha-chain';

const makeServer = () => before('make server', () => ({ port: 1234 }));
const makeCounter = () => beforeEach('nested', () => ({ n: 1 }));

suite('Sibling suites', () => {
    const handles: { server?: ReturnType<typeof makeServer> } = {};

    suite('A', () => {
        const server = makeServer();
        handles.server = server;
        server.test('A sees port', ({ port }) => {
            assert.equal(port, 1234);
        });
    });

    suite('B', () => {
        handles.server?.test('B reuses handle from A', ({ port }) => {
            throw new Error(`Received ${port}`);
        });
    });
});

suite('Nested suite', () => {
    const handles: { counter?: ReturnType<typeof makeCounter> } = {};

    suite('inner', () => {
        const counter = makeCounter();
        handles.counter = counter;
        counter.test('inner sees n', ({ n }) => {
            assert.equal(n, 1);
        });
    });

    handles.counter?.test('parent uses nested handle', ctx => {
        throw new Error(`Received ${JSON.stringify(ctx)}`);
    });
});
