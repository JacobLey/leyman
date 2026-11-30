/**
 * Handles used outside the suite that declares their hook, run by `out-of-scope.spec.ts` in its own Mocha process,
 * and the one such use that is in scope: the parent's `after` chained from a nested suite's `after`.
 */
import assert from 'node:assert/strict';
import { after, before, beforeEach, suite, test } from 'mocha-chain';

const makeServer = () => before('make server', () => ({ port: 1234 }));
const makeCounter = () => beforeEach('nested', () => ({ n: 1 }));
const makeCleanup = () => after('inner cleanup', () => ({ closed: true }));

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

suite('Nested after', () => {
    const handles: { cleanup?: ReturnType<typeof makeCleanup> } = {};

    suite('inner', () => {
        handles.cleanup = makeCleanup();
        test('inner runs', () => {
            assert.ok(handles.cleanup);
        });
    });

    // The parent's `after` hooks run once the nested suite's have, so its context is ready
    handles.cleanup?.after('parent cleanup', ({ closed }) => {
        assert.equal(closed, true);
    });
});
