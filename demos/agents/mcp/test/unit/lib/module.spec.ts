import { expect } from '@leyman/expect';
import { beforeEach, suite } from 'mocha-chain';
import { notesApiFetch } from '#internal/lib/module.js';
import { listen } from '#test/helpers/serve.js';

suite('notesApiFetch', () => {
    const withElsewhere = beforeEach(async () => ({ elsewhere: await listen() }));
    withElsewhere.afterEach(async ({ elsewhere }) => {
        await elsewhere.close();
    });

    withElsewhere.test("Sends no token to another origin than the API's", async ({ elsewhere }) => {
        const authorizations: (string | null)[] = [];
        elsewhere.use(({ headers }) => {
            authorizations.push(headers.get('authorization'));
            return new Response('done');
        });
        // Nothing listens here, so exchanging a token would fail
        const issuer = 'http://127.0.0.1:1';
        const fetch = notesApiFetch({
            issuer,
            baseUrl: 'http://127.0.0.1:2/notes-api',
            resource: 'http://127.0.0.1:2',
            clientId: 'service',
            clientSecret: 'secret',
        })('agent-token');

        await fetch(elsewhere.url);

        expect(authorizations).to.deep.equal([null]);
    });
});
