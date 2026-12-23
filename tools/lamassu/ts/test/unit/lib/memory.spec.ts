import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { domainDocument } from '#test/helpers/domain.js';
import { domainWorld } from '#test/helpers/world.js';

const policy = definePolicy(domainDocument);
const context = { subject: 'ada', now: 0 };

suite('memorySources', () => {
    test('Answers from the world, logging each call with its keys in the order asked', async () => {
        const { sources, log } = memorySources(policy, domainWorld);
        expect(await sources.facts.memberWorkspaces?.(context)).to.deep.equal(['w1']);
        expect(
            await sources.resources.document?.facts?.legalHold?.(
                [{ id: 'd4' }, { id: 'd1' }],
                context
            )
        ).to.deep.equal([
            { key: { id: 'd4' }, value: true },
            { key: { id: 'd1' }, value: false },
        ]);
        expect(
            await sources.resources.folder?.load?.([{ id: 'f2' }, { id: 'f9' }], context)
        ).to.deep.equal([domainWorld.resources.folder.rows[1], null]);
        expect(log).to.deep.equal([
            { fact: 'memberWorkspaces' },
            { resource: 'document', fact: 'legalHold', keys: [{ id: 'd4' }, { id: 'd1' }] },
            { resource: 'folder', keys: [{ id: 'f2' }, { id: 'f9' }] },
        ]);
    });

    test('Gives no source for what the world leaves out, and leaves unanswered a key it leaves out', async () => {
        const { sources } = memorySources(policy, {
            facts: { suspended: false },
            resources: { document: { facts: { legalHold: [] } }, folder: { rows: [] } },
        });
        expect(sources.facts).to.have.keys(['suspended']);
        expect(sources.resources.document?.facts).to.have.keys(['legalHold']);
        // Rows, even none, give a load; a resource without rows has none
        expect(await sources.resources.folder?.load?.([{ id: 'f1' }], context)).to.deep.equal([
            null,
        ]);
        expect(sources.resources.document?.load).to.equal(undefined);
        const gate = createGate(policy, {
            principal: { kind: 'user', id: 'ada' },
            audit: () => {},
            now: 0,
            sources,
        });
        await expect(
            gate.filter('document', domainWorld.resources.document.rows, { views: ['body'] })
        ).to.be.rejectedWith(
            LamassuLoaderError,
            'Loader document.legalHold: didn\'t answer key {"id":"d1"}'
        );
        expect(memorySources(policy, {}).sources).to.deep.equal({ facts: {}, resources: {} });
    });

    test('Refuses a world with a resource or fact the policy does not declare', () => {
        for (const [world, message] of [
            [
                { facts: { admin: true } },
                "The world has viewer fact admin, which the policy doesn't declare",
            ],
            [
                { resources: { memo: {} } },
                "The world has resource memo, which the policy doesn't declare",
            ],
            [
                { resources: { document: { facts: { pinned: [] } } } },
                "The world has fact document.pinned, which the policy doesn't declare",
            ],
        ] as const) {
            expect(() => memorySources(policy, world)).to.throw(LamassuUsageError, message);
        }
    });
});
