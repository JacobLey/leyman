import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { NotesCliLoginError } from '#internal/lib/errors.js';
import { loginWithDevice } from '#internal/lib/oauth.js';
import { deviceError, deviceTokens, listenDevice } from '#test/helpers/device.js';

/**
 * Logs in at a server that answers each poll as told, on a clock that only the waits between polls move.
 *
 * @param answers - The token endpoint's, one per poll. `null` drops the connection instead
 * @param options - What else the server says
 * @returns The login's outcome, how long it waited before each poll in seconds, and what the user was shown
 */
const pollThrough = async (
    answers: readonly (Response | null)[],
    options?: Parameters<typeof listenDevice>[1]
) => {
    const device = await listenDevice(answers, options);
    const waits: number[] = [];
    const shown: unknown[] = [];
    let now = 0;
    try {
        const [login] = await Promise.allSettled([
            loginWithDevice({
                api: device.url,
                clientId: 'notes-cli',
                show: verification => {
                    shown.push(verification);
                },
                timeoutSeconds: 20,
                clock: {
                    now: () => now,
                    sleep: async milliseconds => {
                        now += milliseconds;
                        waits.push(milliseconds / 1000);
                    },
                },
            }),
        ]);
        return { login, waits, shown, url: device.url };
    } finally {
        await device.close();
    }
};

suite('loginWithDevice', () => {
    test('Polls slower when asked to', async () => {
        const { login, waits, shown, url } = await pollThrough(
            [deviceError('authorization_pending'), deviceError('slow_down'), deviceTokens()],
            { interval: 1 }
        );

        expect(login).to.have.nested.property('value.api', url);
        // Five seconds slower after `slow_down` (RFC 8628 §3.5)
        expect(waits).to.deep.equal([1, 1, 6]);
        // No complete URI, so the user types the code
        expect(shown).to.deep.equal([{ uri: `${url}/device`, userCode: 'WDJB-MJHT' }]);
    });

    test('Polls every five seconds when the server names no interval', async () => {
        const { waits } = await pollThrough([deviceError('authorization_pending'), deviceTokens()]);

        expect(waits).to.deep.equal([5, 5]);
    });

    for (const [name, answer] of [
        ['a gateway fails', new Response('Bad gateway', { status: 502 })],
        ['the connection is lost', null],
    ] as const) {
        test(`Goes on, slower, when ${name}`, async () => {
            const { login, waits } = await pollThrough([answer, deviceTokens()], { interval: 1 });

            expect(login.status).to.equal('fulfilled');
            expect(waits).to.deep.equal([1, 6]);
        });
    }

    test('Gives up once the time is over, however the polls failed', async () => {
        const { login, waits } = await pollThrough([null, null, null, null], { interval: 1 });

        expect(waits).to.deep.equal([1, 6, 11, 16]);
        expect(login)
            .to.have.property('reason')
            .that.is.instanceOf(NotesCliLoginError)
            .with.property('message', 'Login timed out after 20s. Run notes login again.');
    });

    test('Fails at once for an answer that is not OAuth', async () => {
        const { login, waits } = await pollThrough([new Response('Not found', { status: 404 })]);

        expect(login).to.have.property('reason').that.is.not.instanceOf(NotesCliLoginError);
        expect(waits).to.have.length(1);
    });

    test('Fails at once when there is nowhere to poll', async () => {
        const { login, waits } = await pollThrough([], { hasTokenEndpoint: false });

        expect(login).to.have.nested.property('reason.message').that.includes('token_endpoint');
        expect(waits).to.have.length(1);
    });
});
