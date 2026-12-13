import type { Verdict } from '#internal/lib/verdict.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    LamassuApplyError,
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';

const denied = (id: string): Verdict => ({
    resource: 'document',
    key: { id },
    view: 'envelope',
    decision: 'deny',
    decidedBy: { kind: 'no-allow' },
    definite: true,
    tier: 0,
    rules: [],
    reasons: [],
});

suite('Errors', () => {
    test('Are named for their class, with what each is about in the message', () => {
        expect(new LamassuPolicyError('shape', '', 'must be an object')).to.include({
            name: 'LamassuPolicyError',
            message: '/: must be an object',
            path: '',
        });
        expect(new LamassuPolicyError('meaning', '/facts/0', 'is unknown')).to.include({
            name: 'LamassuPolicyError',
            message: '/facts/0: is unknown',
        });
        expect(new LamassuUsageError('no view')).to.include({
            name: 'LamassuUsageError',
            message: 'no view',
        });
        expect(new LamassuRowError('document', 'title', 'is missing')).to.include({
            name: 'LamassuRowError',
            message: 'document.title: is missing',
        });
        expect(new LamassuLoaderError('share', 'answered twice')).to.include({
            name: 'LamassuLoaderError',
            message: 'Loader share: answered twice',
        });
        expect(new LamassuApplyError('document', 'returned 2 rows')).to.include({
            name: 'LamassuApplyError',
            message: 'Applier for document: returned 2 rows',
            resource: 'document',
        });
        expect(new LamassuCodeRuleError('ticket', 'even', 'returned 1')).to.include({
            name: 'LamassuCodeRuleError',
            message: 'Code rule ticket.even: returned 1',
        });
    });

    test('Names up to three denied rows and views in the message, and every one in its verdicts', () => {
        const three = new LamassuDeniedError(['d1', 'd2', 'd3'].map(id => denied(id)));
        expect(three).to.include({
            name: 'LamassuDeniedError',
            message:
                'Denied 3 of the required rows and views: document.envelope {"id":"d1"}, ' +
                'document.envelope {"id":"d2"}, document.envelope {"id":"d3"}',
        });
        const four = new LamassuDeniedError(['d1', 'd2', 'd3', 'd4'].map(id => denied(id)));
        expect(four.message).to.equal(
            'Denied 4 of the required rows and views: document.envelope {"id":"d1"}, ' +
                'document.envelope {"id":"d2"}, document.envelope {"id":"d3"}, ...'
        );
        expect(four.verdicts).to.have.length(4);
    });
});
