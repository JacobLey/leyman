import type * as PolicyModule from '#internal/lib/policy.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuPolicyError, LamassuUsageError } from '#internal/lib/errors.js';
import {
    closeScope,
    createGate,
    definePolicy,
    describePolicy,
    memorySources,
} from '#internal/lib/policy.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';
import { domainWorld } from '#test/helpers/world.js';

/**
 * Rebuilds every object of a document with its keys in reverse order, as a parser that keeps no key order might.
 *
 * @param value - part of a document
 * @returns the same data, keys reversed
 */
const reversed = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(item => reversed(item));
    }
    if (typeof value === 'object' && value !== null) {
        return Object.fromEntries(
            Object.entries(value)
                .toReversed()
                .map(([key, item]) => [key, reversed(item)])
        );
    }
    return value;
};

suite('policy', () => {
    test('Defines a policy from a document, holding a frozen copy of it', () => {
        const document = copyDocument() as typeof domainDocument;
        const policy = definePolicy(document);
        expect(Object.isFrozen(policy)).to.equal(true);
        expect(policy.document).to.deep.equal(document);
        expect(policy.document).to.not.equal(document);
        expect(Object.isFrozen(policy.document.resources.document?.views.body?.deny[0])).to.equal(
            true
        );
        expect(describePolicy(policy).required.viewerFacts).to.deep.equal(['suspended']);
        // Changing the document afterwards changes nothing
        (document.resources as Record<string, unknown>).document = undefined;
        expect(describePolicy(policy).resources.document).to.not.equal(undefined);
    });

    test("Never depends on the order of an object's keys", async () => {
        const policy = definePolicy(domainDocument);
        const flipped = definePolicy(reversed(domainDocument));
        expect(JSON.stringify(describePolicy(flipped).delegations)).to.equal(
            JSON.stringify(describePolicy(policy).delegations)
        );
        expect(describePolicy(flipped)).to.deep.equal(describePolicy(policy));
        const run = async (subject: typeof policy): Promise<unknown> => {
            const { sources, log } = memorySources(subject, domainWorld);
            const gate = createGate(subject, {
                sources,
                principal: { kind: 'user', id: 'ada' },
                audit: () => {},
                now: 1000,
            });
            const verdicts = await gate.explain('document', domainWorld.resources.document.rows, {
                views: ['envelope', 'body'],
            });
            return { verdicts, log };
        };
        expect(JSON.stringify(await run(flipped))).to.equal(JSON.stringify(await run(policy)));
        // With mistakes in two resources and two views, the same one is reported either way
        const broken = structuredClone(copyDocument()) as {
            resources: Record<string, { views: Record<string, { columns: string[] }> }>;
        };
        broken.resources.folder!.views.envelope!.columns.push('nope');
        broken.resources.document!.views.envelope!.columns.push('nope');
        broken.resources.document!.views.body!.columns.push('nope');
        for (const document of [broken, reversed(broken)]) {
            expect(() => definePolicy(document))
                .to.throw(LamassuPolicyError)
                .with.property('path', '/resources/document/views/body/columns/2');
        }
    });

    test('Refuses a document that is not a valid policy', () => {
        expect(() => definePolicy({ ...copyDocument(), lamassu: '9' })).to.throw(
            LamassuPolicyError
        );
        expect(() =>
            definePolicy(domainDocument, { code: { document: { business: () => true } } })
        ).to.throw(LamassuPolicyError, 'undeclared code rule "business"');
    });

    test('Says which relations a fact may declare', () => {
        const withFact = (relation: unknown, type: unknown): unknown => {
            const document = structuredClone(copyDocument()) as {
                resources: { folder: { facts: Record<string, unknown>[] } };
            };
            document.resources.folder.facts[0] = {
                ...document.resources.folder.facts[0],
                relation,
                type,
            };
            return document;
        };
        expect(() => definePolicy(withFact('subject', 'set<string>'))).to.throw(
            LamassuPolicyError,
            '/resources/folder/facts/0/relation: must be "key" or "keyAndSubject"'
        );
        expect(() => definePolicy(withFact('key', 'set<string>?'))).to.throw(
            LamassuPolicyError,
            "/resources/folder/facts/0/relation: a relational fact is a set that isn't nullable, a nullable record, or a " +
                "boolean that isn't nullable, not set<string>?"
        );
    });

    test('Closes a scope over every view its views delegate to, deny rules included', async () => {
        const view = (rules: object) => ({
            columns: ['id'],
            allow: [],
            deny: [],
            boundary: [],
            ...rules,
        });
        const resource = (columns: object, views: object) => ({
            key: ['id'],
            columns: { id: 'string', ...columns },
            immutable: [],
            facts: [],
            code: [],
            views,
        });
        const chain = definePolicy({
            lamassu: '0.3',
            subject: 'string',
            facts: [],
            resources: {
                a: resource(
                    { bId: 'string' },
                    {
                        v: view({
                            allow: [
                                {
                                    name: 'viaB',
                                    condition: { visible: { view: 'b.v', via: ['bId'] } },
                                },
                            ],
                        }),
                    }
                ),
                b: resource(
                    { cId: 'string' },
                    {
                        v: view({
                            allow: [{ name: 'all', condition: { const: true } }],
                            deny: [
                                {
                                    name: 'viaC',
                                    condition: { visible: { view: 'c.v', via: ['cId'] } },
                                },
                            ],
                        }),
                    }
                ),
                c: resource(
                    {},
                    { v: view({ allow: [{ name: 'all', condition: { const: true } }] }) }
                ),
            },
        });
        expect(closeScope(chain, ['a.v'])).to.deep.equal(['a.v', 'b.v', 'c.v']);
        expect(closeScope(chain, ['c.v', 'b.v', 'c.v'])).to.deep.equal(['c.v', 'b.v']);
        expect(closeScope(chain, [])).to.deep.equal([]);
        expect(Object.isFrozen(closeScope(chain, ['a.v']))).to.equal(true);
        const policy = definePolicy(domainDocument);
        expect(closeScope(policy, ['attachment.content'])).to.deep.equal([
            'attachment.content',
            'document.body',
        ]);
        for (const id of ['document', 'document.nope', 7]) {
            expect(() => closeScope(policy, [id as never])).to.throw(
                LamassuUsageError,
                `${JSON.stringify(id)} isn't a view or write op of the policy`
            );
        }
        // An agent scoped to attachments alone sees none: each one's delegation to its document is outside the scope
        const agentGate = (scope: readonly `${string}.${string}`[]) =>
            createGate(policy, {
                principal: { kind: 'delegated', user: 'ada', agent: 'bot', scope },
                now: 1000,
                sources: memorySources(policy, domainWorld).sources,
                audit: () => {},
            });
        const attachments = domainWorld.resources.attachment.rows;
        const asUser = await createGate(policy, {
            principal: { kind: 'user', id: 'ada' },
            now: 1000,
            sources: memorySources(policy, domainWorld).sources,
            audit: () => {},
        }).filter('attachment', attachments, { views: ['content'] });
        expect(asUser.visible).not.to.deep.equal([]);
        const narrow = await agentGate(['attachment.content']).filter('attachment', attachments, {
            views: ['content'],
        });
        expect(narrow.visible).to.deep.equal([]);
        const closed = await agentGate(closeScope(policy, ['attachment.content'])).filter(
            'attachment',
            attachments,
            { views: ['content'] }
        );
        expect(closed).to.deep.equal(asUser);
    });

    test('Refuses anything but a policy from definePolicy', () => {
        for (const policy of [{}, null, 'policy', { document: null }, { document: {} }]) {
            expect(() => describePolicy(policy as never)).to.throw(
                LamassuUsageError,
                /^Expected a policy from buildPolicy or definePolicy$/v
            );
            expect(() => memorySources(policy as never, {})).to.throw(LamassuUsageError);
            expect(() =>
                createGate(policy as never, {
                    principal: { kind: 'user', id: 'ada' },
                    sources: { facts: {}, resources: {} },
                    audit: () => {},
                    now: 0,
                })
            ).to.throw(LamassuUsageError, /^Expected a policy from buildPolicy or definePolicy$/v);
        }
    });

    test('Says a policy from another copy of lamassu comes from one, and refuses it', async () => {
        // The same module at another URL is a second copy, as two installed versions are
        const copy = (await import(
            `${import.meta.resolve('#internal/lib/policy.js')}?copy`
        )) as typeof PolicyModule;
        const otherCopy = copy.definePolicy(domainDocument);
        const message =
            'Expected a policy from buildPolicy or definePolicy, and this one looks like it comes from another copy ' +
            'of lamassu: two copies are loaded. Rebuild it for this copy with definePolicy(policy.document, { code }), ' +
            'or load a single copy';
        expect(() => describePolicy(otherCopy)).to.throw(LamassuUsageError, message);
        expect(() =>
            createGate(otherCopy, {
                principal: { kind: 'user', id: 'ada' },
                sources: { facts: {}, resources: {} },
                audit: () => {},
                now: 0,
            })
        ).to.throw(LamassuUsageError, message);
        expect(() => describePolicy(definePolicy(otherCopy.document))).not.to.throw();
    });
});
