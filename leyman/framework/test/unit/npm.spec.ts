import { expect } from '@leyman/expect';
import { npmPackument } from '@leyman/framework';
import { afterEach, suite, test } from 'mocha-chain';

suite('npmPackument', () => {
    const realFetch = fetch;
    const respond = (status: number, body: unknown = {}): void => {
        // eslint-disable-next-line unicorn/no-global-object-property-assignment -- npmPackument calls the global fetch
        globalThis.fetch = async (input: Parameters<typeof fetch>[0]) => {
            expect(input).to.equal('https://registry.npmjs.org/@scope/pkg');
            return Response.json(body, { status });
        };
    };

    afterEach(() => {
        // eslint-disable-next-line unicorn/no-global-object-property-assignment -- Restores the stub above
        globalThis.fetch = realFetch;
    });

    test("Reads the package's packument", async () => {
        const packument = {
            'dist-tags': { latest: '1.2.3' },
            versions: { '1.2.3': {} },
            time: { '1.2.3': '2026-11-01T00:00:00.000Z' },
        };
        respond(200, packument);
        expect(await npmPackument('@scope/pkg')).to.deep.equal(packument);
    });

    test('Is undefined for a package npm lacks', async () => {
        respond(404);
        expect(await npmPackument('@scope/pkg')).to.equal(undefined);
    });

    test('Rejects when the registry fails', async () => {
        respond(503);
        await expect(npmPackument('@scope/pkg')).to.eventually.be.rejectedWith(
            "npm's registry answered 503 for @scope/pkg"
        );
    });
});
