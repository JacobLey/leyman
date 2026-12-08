import { expect } from 'chai';
import { Linter, RuleTester } from 'eslint';
import { suite, test } from 'mocha';
import { leymanPlugin } from '#internal/lib/plugins.js';

RuleTester.describe = suite;
RuleTester.it = test;
RuleTester.itOnly = test.only;

const ruleTester = new RuleTester();
ruleTester.run('leyman/no-conditional-in-test', leymanPlugin.rules['no-conditional-in-test'], {
    valid: [
        {
            name: 'Straight-line test',
            code: "test('a', () => { expect(f()).to.equal(1); });",
        },
        {
            name: 'try/finally cleans up on every path',
            code: "test('a', () => { const b = open(); try { use(b); } finally { b.close(); } });",
        },
        {
            name: 'Logical expressions are values',
            code: "test('a', () => { expect(a ?? {}).to.eql({}); const b = c && d; });",
        },
        {
            name: 'Branches outside any test',
            code: 'if (a) { b(); }\nconst c = d ? 1 : 2;\ntry { e(); } catch { f(); }',
        },
        {
            name: 'Branches in hooks',
            code: "beforeEach(() => { if (a) { b(); } });\nsuite('a', () => { const b = c ? 1 : 2; });",
        },
        {
            name: 'Branches in a function defined in the test',
            code: "test('a', () => { const fake = b => (b ? 1 : 2); stub.callsFake(c => { if (c) { return 1; } return 2; }); [1].map(d => { switch (d) {} }); });",
        },
        {
            name: 'Branches in a function declared in the test',
            code: "test('a', () => { function fake(b) { try { b(); } catch { return 1; } } use(fake); });",
        },
        {
            name: 'Function called immediately outside a test',
            code: '(() => { if (a) { b(); } })();',
        },
        {
            name: 'Function passed as the title',
            code: 'test(() => { if (a) { b(); } });',
        },
        {
            name: 'Not a test registrar',
            code: "run('a', () => { if (a) { b(); } });\nfoo.only('a', () => { if (a) { b(); } });\nfoo.bar('a', () => { if (a) { b(); } });",
        },
        {
            name: 'Computed or private members, and calls, are not registrars',
            code: "foo['test']('a', () => { if (a) { b(); } });\ntest()('a', () => { if (a) { b(); } });\nclass A { #test() {} b() { this.#test('a', () => { if (a) { b(); } }); } }",
        },
    ],
    invalid: [
        {
            name: 'if',
            code: "test('a', () => { if (a) { b(); } });",
            errors: [{ messageId: 'conditional', data: { kind: 'if' }, column: 19 }],
        },
        {
            name: 'switch',
            code: "it('a', function () { switch (a) { default: } });",
            errors: [{ messageId: 'conditional', data: { kind: 'switch' } }],
        },
        {
            name: 'Conditional expression',
            code: "specify('a', async () => { await f(a ? 1 : 2); });",
            errors: [{ messageId: 'conditional', data: { kind: '?:' } }],
        },
        {
            name: 'catch',
            code: "xit('a', () => { try { f(); } catch (err) { expect(err).to.be.an('error'); } });",
            errors: [{ messageId: 'catch', column: 31 }],
        },
        {
            name: 'try/catch/finally',
            code: "test('a', () => { try { f(); } catch { g(); } finally { h(); } });",
            errors: [{ messageId: 'catch' }],
        },
        {
            name: 'Nested in blocks and loops of the body',
            code: "test('a', () => { for (const b of c) { { if (b) { d(); } } } });",
            errors: [{ messageId: 'conditional', data: { kind: 'if' } }],
        },
        {
            name: 'Chained from a hook or a fixture',
            code: "withDb.test('a', () => { if (a) {} });\nbefore(() => ({})).it('b', () => { if (a) {} });\nwithDatabase().specify('c', () => { if (a) {} });\nwithDb.xit('d', () => { if (a) {} });",
            errors: [1, 2, 3, 4].map(line => ({ messageId: 'conditional', line })),
        },
        {
            name: 'Modifiers',
            code: "test.only('a', () => { if (a) {} });\ntest.skip('b', () => { if (a) {} });\nwithDb.test.only('c', () => { if (a) {} });\nwithDb.it.skip('d', () => { if (a) {} });",
            errors: [1, 2, 3, 4].map(line => ({ messageId: 'conditional', line })),
        },
        {
            name: 'Body after options, as Vitest takes them',
            code: "test('a', { timeout: 10 }, () => { if (a) {} });",
            errors: [{ messageId: 'conditional' }],
        },
        {
            name: 'Function called immediately in the test',
            code: "test('a', () => { const err = (() => { try { f(); } catch (e) { return e; } })(); });",
            errors: [{ messageId: 'catch' }],
        },
        {
            name: 'Function called immediately, in a function called immediately, in the test',
            code: "test('a', () => { (() => (() => (a ? 1 : 2))())(); });",
            errors: [{ messageId: 'conditional' }],
        },
    ],
});

suite('leyman/no-conditional-in-test messages', () => {
    test('Names the branch, and how to assert an error instead of catching it', () => {
        const linter = new Linter();
        const messages = linter
            .verify("test('a', () => { if (a) {} try { b(); } catch {} });", [
                {
                    plugins: { leyman: leymanPlugin },
                    rules: { 'leyman/no-conditional-in-test': 'error' },
                },
            ])
            .map(({ message }) => message);
        expect(messages).to.have.length(2);
        expect(messages[0]).to.include('A test runs one path, so has no `if`.');
        expect(messages[1]).to.include(
            'A test asserts the error it expects, rather than catching it.'
        );
    });
});
