/**
 * Handles used outside the suite that declares their hook, run by `out-of-scope.spec.ts` in its own Vitest process.
 *
 * Vitest collects a nested suite only after its parent's callback returns, so a handle from a nested suite is used in
 * a sibling of that suite, rather than in its parent.
 */
import { expect } from 'vitest';
import { beforeAll, beforeEach, describe } from 'vitest-chain';

const makeServer = () => beforeAll(() => ({ port: 1234 }));
const makeCounter = () => beforeEach(() => ({ n: 1 }));

describe('Sibling suites', () => {
    const handles: { server?: ReturnType<typeof makeServer> } = {};

    describe('A', () => {
        const server = makeServer();
        handles.server = server;
        server.test('A sees port', ({ port }) => {
            expect(port).toBe(1234);
        });
    });

    describe('B', () => {
        handles.server?.test('B reuses handle from A', ({ port }) => {
            throw new Error(`Received ${port}`);
        });
    });
});

describe('Nested suites', () => {
    const handles: { counter?: ReturnType<typeof makeCounter> } = {};

    describe('inner', () => {
        const counter = makeCounter();
        handles.counter = counter;
        counter.test('inner sees n', ({ n }) => {
            expect(n).toBe(1);
        });
    });

    describe('other', () => {
        handles.counter?.test('other uses handle from inner', ctx => {
            throw new Error(`Received ${JSON.stringify(ctx)}`);
        });
    });
});
