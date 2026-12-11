import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuPolicyError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';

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

    test('Refuses a document that is not a valid policy', () => {
        expect(() => definePolicy({ ...copyDocument(), lamassu: '9' })).to.throw(
            LamassuPolicyError
        );
        expect(() =>
            definePolicy(domainDocument, { code: { document: { business: () => true } } })
        ).to.throw(LamassuPolicyError, 'undeclared code rule "business"');
    });

    test('Refuses anything but a policy from definePolicy', () => {
        // An object that only looks like a policy isn't one
        const fake = { document: domainDocument };
        for (const policy of [{}, null, fake]) {
            expect(() => describePolicy(policy as never)).to.throw(
                LamassuUsageError,
                'Expected a policy from buildPolicy or definePolicy'
            );
            expect(() => memorySources(policy as never, {})).to.throw(LamassuUsageError);
            expect(() =>
                createGate(policy as never, {
                    principal: { kind: 'user', id: 'ada' },
                    sources: { facts: {}, resources: {} },
                    audit: () => {},
                    now: 0,
                })
            ).to.throw(LamassuUsageError, 'Expected a policy from buildPolicy or definePolicy');
        }
    });
});
