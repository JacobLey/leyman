import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuPolicyError, LamassuUsageError } from '#internal/lib/errors.js';
import {
    createGate,
    definePolicy,
    describePolicy,
    memorySources,
    Policy,
} from '#internal/lib/policy.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';

suite('policy', () => {
    test('Defines a policy from a document, frozen', () => {
        const policy = definePolicy(domainDocument);
        expect(policy).to.be.instanceOf(Policy);
        expect(Object.isFrozen(policy)).to.equal(true);
        expect(describePolicy(policy).required.viewerFacts).to.deep.equal(['suspended']);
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
        const fake = Object.create(Policy.prototype) as Policy;
        for (const policy of [{}, null, fake]) {
            expect(() => describePolicy(policy as never)).to.throw(
                LamassuUsageError,
                'Expected a policy from definePolicy'
            );
            expect(() => memorySources(policy as never, {})).to.throw(LamassuUsageError);
            expect(() =>
                createGate(policy as never, {
                    principal: { kind: 'user', id: 'ada' },
                    sources: { facts: {}, resources: {} },
                    audit: () => {},
                    now: 0,
                })
            ).to.throw(LamassuUsageError, 'Expected a policy from definePolicy');
        }
    });
});
