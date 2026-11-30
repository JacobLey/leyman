import type { Context } from 'mocha';
import type { Differences, HandleCase } from '#test/helpers/differential.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { before, suite } from 'mocha-chain';
import {
    buildGoDifferential,
    differences,
    fingerprintCase,
    GoDifferential,
    handleCase,
    identityCase,
    keyValues,
    rawTarget,
} from '#test/helpers/differential.js';

/**
 * Fixed seeds, so every run checks the same cases. A long hunt runs the same properties on other seeds and far more
 * cases: none of them is part of the test.
 */
const seed = 20_261_129;

const encoder = new TextEncoder();

/**
 * Cases found by hunting, kept whatever the seeds generate.
 */
const regressions = {
    /**
     * Go removed a tab or newline before decoding the bytes around it as UTF-8, so `\xC2\t\xAC` became `¬` (and
     * `\r\xE2\x82` two U+FFFD), where the URL parser decodes first and gets three U+FFFD (one).
     */
    targets: [
        [0x2f, 0xc2, 0x09, 0xac],
        [0x2f, 0x0d, 0xe2, 0x82],
        [0x2f, 0xc2, 0x09, 0xac, 0xb6, 0x5b],
    ].map(bytes => Uint8Array.from(bytes)),
    /**
     * Requests the implementations hashed differently until the spec decided them: a GET or HEAD body (Go hashed it,
     * where `fetch` can't carry one), and a named Host with an absolute-form target (Go took the target's authority,
     * as RFC 9112 says, where the TypeScript server took the header received). The target with credentials is compared
     * in Go only, as a `Request` can't be built from a URL with credentials, so the TypeScript server never gets one;
     * the last case compares both.
     */
    requests: [
        { method: 'GET', target: '/notes', body: '{}', named: [] },
        { method: 'head', target: '/notes', body: 'x', named: [] },
        // eslint-disable-next-line sonarjs/no-clear-text-protocols -- An absolute-form target, never fetched
        { method: 'PUT', target: 'http://user@host:8080/notes', body: '{}', named: ['host'] },
        { method: 'POST', target: 'HTTP://[::1]?q', body: '', named: ['Host'] },
    ].map(
        ({ method, target, body, named }): HandleCase => ({
            method,
            named,
            target: encoder.encode(target),
            headers: [
                ['Host', encoder.encode('interop')],
                ['Idempotency-Key', encoder.encode('k')],
            ],
            body: encoder.encode(body),
            scope: 'scope',
            operation: undefined,
        })
    ),
};

const property = async <T>(
    arbitrary: fc.Arbitrary<T>,
    check: (input: T) => Promise<Differences>,
    numRuns: number
): Promise<void> =>
    fc.assert(
        fc.asyncProperty(arbitrary, async input => {
            expect(await check(input)).to.deep.equal({});
        }),
        { seed, numRuns }
    );

suite('TypeScript, Go and the spec give the same answers', () => {
    const withGo = before(async function (this: Context) {
        this.timeout(120_000);
        await buildGoDifferential();
        return { go: GoDifferential.start() };
    });
    withGo.after(async ({ go }) => {
        await go.close();
    });

    withGo.test('Request targets', async function (this: Context, { go }) {
        this.timeout(60_000);
        for (const raw of regressions.targets) {
            expect(await differences.target(go, raw), String(raw)).to.deep.equal({});
        }
        await property(rawTarget, async raw => differences.target(go, raw), 3000);
    });

    withGo.test('Idempotency-Key headers', async function (this: Context, { go }) {
        this.timeout(60_000);
        await property(keyValues, async values => differences.key(go, values), 3000);
    });

    withGo.test('Identities', async function (this: Context, { go }) {
        this.timeout(60_000);
        await property(identityCase, async input => differences.identity(go, input), 2000);
    });

    withGo.test('Fingerprints', async function (this: Context, { go }) {
        this.timeout(60_000);
        await property(fingerprintCase, async input => differences.fingerprint(go, input), 2000);
    });

    withGo.test('Requests, read as each server reads them', async function (this: Context, { go }) {
        this.timeout(60_000);
        for (const input of regressions.requests) {
            expect(await differences.handle(go, input), input.method).to.deep.equal({});
        }
        await property(handleCase, async input => differences.handle(go, input), 3000);
    });
});
