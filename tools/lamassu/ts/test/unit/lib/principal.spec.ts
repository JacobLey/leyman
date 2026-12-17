import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { domainDocument } from '#test/helpers/domain.js';
import { labPolicy, labWorld } from '#test/helpers/lab.js';
import { domainWorld } from '#test/helpers/world.js';

const policy = definePolicy(domainDocument);

const startWith = (principal: unknown, gatePolicy = policy, world: object = domainWorld): void => {
    createGate(gatePolicy, {
        sources: memorySources(gatePolicy, world).sources,
        principal: principal as never,
        audit: () => {},
        now: 0,
    });
};

suite('principal', () => {
    test('Accepts every kind of principal', () => {
        for (const principal of [
            { kind: 'user', id: 'ada' },
            { kind: 'delegated', user: 'ada', agent: 'assistant', scope: [] },
            { kind: 'service', name: 'mailer', about: 'ada', scope: ['document.body'] },
            {
                kind: 'unbounded-service',
                name: 'indexer',
                reason: 'reindex',
                scope: ['folder.envelope', 'attachment.content'],
            },
        ]) {
            expect(() => {
                startWith(principal);
            }).to.not.throw();
        }
    });

    test('Reads each field of a principal once, and plays and audits that copy', async () => {
        let reads = 0;
        const agent = { user: 'ada', agent: 'assistant', scope: ['document.envelope'] };
        // A kind that turns into an unbounded service once read: only the first read counts
        Object.defineProperty(agent, 'kind', {
            enumerable: true,
            get: () => {
                reads += 1;
                return reads === 1 ? 'delegated' : 'unbounded-service';
            },
        });
        const audit: unknown[] = [];
        const gate = createGate(policy, {
            sources: memorySources(policy, domainWorld).sources,
            principal: agent as never,
            audit: entry => {
                audit.push(entry);
            },
            now: 0,
        });
        // Changing the scope afterwards changes nothing either
        agent.scope.push('document.body');
        const { visible } = await gate.filter('document', domainWorld.resources.document.rows, {
            views: ['envelope'],
        });
        const bypassed = await gate.unsafeBypass('document', [], { reason: 'audit check' });
        expect(reads).to.equal(1);
        expect(bypassed).to.deep.equal([]);
        // What ada sees; an unbounded service would see d2 too
        expect(visible.map(row => row.id)).to.deep.equal(['d1', 'd3', 'd4']);
        expect(audit).to.deep.equal([
            {
                kind: 'bypass',
                resource: 'document',
                keys: [],
                reason: 'audit check',
                principal: {
                    kind: 'delegated',
                    user: 'ada',
                    agent: 'assistant',
                    scope: ['document.envelope'],
                },
                now: 0,
            },
        ]);
    });

    test('Refuses a principal that is not valid, naming the field', () => {
        for (const [principal, message] of [
            [null, 'principal must be an object'],
            [['user'], 'principal must be an object'],
            ['ada', 'principal must be an object'],
            [
                { kind: 'admin' },
                'principal.kind must be user, delegated, service or unbounded-service, not "admin"',
            ],
            [
                { id: 'ada' },
                'principal.kind must be user, delegated, service or unbounded-service, not undefined',
            ],
            [{ kind: 'user', id: 7 }, 'principal.id must be a well-formed string'],
            [{ kind: 'user', id: 'ada\u{D800}' }, 'principal.id must be a well-formed string'],
            [
                { kind: 'delegated', user: 'ada', agent: '', scope: [] },
                'principal.agent must be a non-blank string',
            ],
            [
                { kind: 'delegated', user: 5, agent: 'assistant', scope: [] },
                'principal.user must be a well-formed string',
            ],
            [
                { kind: 'service', name: ' \u{85}\u{3000}', about: 'ada', scope: [] },
                'principal.name must be a non-blank string',
            ],
            [
                { kind: 'service', name: 'mailer', about: null, scope: [] },
                'principal.about must be a well-formed string',
            ],
            [
                { kind: 'unbounded-service', name: 'indexer', reason: '', scope: [] },
                'principal.reason must be a non-blank string',
            ],
            [
                { kind: 'unbounded-service', reason: 'reindex', scope: [] },
                'principal.name must be a non-blank string',
            ],
        ] as const) {
            expect(() => {
                startWith(principal);
            }).to.throw(LamassuUsageError, message);
        }
    });

    test("Refuses a field the principal's kind doesn't have, so nothing is silently ignored", () => {
        for (const [principal, message] of [
            [
                { kind: 'user', id: 'ada', scope: ['document.envelope'] },
                "principal.scope isn't a field of a user principal",
            ],
            [
                { kind: 'delegated', user: 'ada', agent: 'a', scope: [], scopes: [] },
                "principal.scopes isn't a field of a delegated principal",
            ],
            [
                { kind: 'service', name: 'mailer', about: 'ada', scope: [], reason: 'r' },
                "principal.reason isn't a field of a service principal",
            ],
            [
                { kind: 'unbounded-service', name: 'i', reason: 'r', scope: [], about: 'ada' },
                "principal.about isn't a field of a unbounded-service principal",
            ],
        ] as const) {
            expect(() => {
                startWith(principal);
            }).to.throw(LamassuUsageError, message);
        }
        // A field holding undefined is not given
        expect(() => {
            startWith({ kind: 'user', id: 'ada', scope: undefined });
        }).to.not.throw();
    });

    test("Counts only Unicode's white space as blank, not what a trim function removes", () => {
        expect(() => {
            startWith({ kind: 'service', name: '\u{FEFF}', about: 'ada', scope: [] });
        }).to.not.throw();
        expect(() => {
            startWith({ kind: 'service', name: '\u{2028}\t', about: 'ada', scope: [] });
        }).to.throw(LamassuUsageError, 'principal.name must be a non-blank string');
    });

    test('Refuses a scope that names anything but a view of the policy', () => {
        expect(() => {
            startWith({
                kind: 'delegated',
                user: 'ada',
                agent: 'assistant',
                scope: 'document.body',
            });
        }).to.throw(LamassuUsageError, 'principal.scope must be an array of view ids');
        for (const id of ['document.nope', 'nope.body', 'document.body.extra', 'document', '', 5]) {
            expect(() => {
                startWith({ kind: 'service', name: 'mailer', about: 'ada', scope: [id] });
            }).to.throw(
                LamassuUsageError,
                `principal.scope names ${JSON.stringify(id)}, which isn't a view or write op of the policy`
            );
        }
    });

    test("Checks the subject against the policy's subject type", () => {
        expect(() => {
            startWith({ kind: 'user', id: 7 }, labPolicy(), labWorld);
        }).to.not.throw();
        for (const id of ['7', 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            expect(() => {
                startWith({ kind: 'user', id }, labPolicy(), labWorld);
            }).to.throw(LamassuUsageError, 'principal.id must be a safe integer');
        }
    });
});
