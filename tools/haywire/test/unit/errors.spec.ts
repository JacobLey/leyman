import { expect } from '@leyman/expect';
import { identifier } from 'haywire';
import * as publicErrors from 'haywire';
import { suite, test } from 'mocha-chain';
import * as errors from '#errors';

// The fix `HaywireCircularDependencyError` suggests, after the cycles
const cycleHint =
    'A cycle needs a dependency marked `.deferred()`, and one that closes through a supplier also needs a singleton on it, or a request scope with every supplier on it propagating scope';

suite('errors', () => {
    test('Every error class is exported', () => {
        const errorClasses = Object.entries(errors).filter(([name]) => name.startsWith('Haywire'));
        expect(errorClasses).to.have.length(18);
        for (const [name, errorClass] of errorClasses) {
            expect(publicErrors).to.have.property(name, errorClass);
        }
    });

    test('Every error is named after its class', () => {
        const a = identifier<string>('A');
        const samples = {
            HaywireDuplicateOutputError: new errors.HaywireDuplicateOutputError([a]),
            HaywireBindingNotFoundError: new errors.HaywireBindingNotFoundError([a]),
            HaywireCircularDependencyError: new errors.HaywireCircularDependencyError([[a]]),
            HaywireSyncSupplierError: new errors.HaywireSyncSupplierError([]),
            HaywireProviderMissingError: new errors.HaywireProviderMissingError([a]),
            HaywireDisposerScopeError: new errors.HaywireDisposerScopeError([a]),
            HaywireContainerDisposedError: new errors.HaywireContainerDisposedError(),
            HaywireNotCreatedYetError: new errors.HaywireNotCreatedYetError(a),
            HaywireNullResponseError: new errors.HaywireNullResponseError(a),
            HaywireUndefinedResponseError: new errors.HaywireUndefinedResponseError(a),
            HaywireInstanceOfResponseError: new errors.HaywireInstanceOfResponseError(a, 1),
            HaywireListResponseError: new errors.HaywireListResponseError(a, 1),
            HaywireProviderError: new errors.HaywireProviderError(a, 1),
            HaywireMultiError: new errors.HaywireMultiError([1, 2]),
        };
        for (const [name, error] of Object.entries(samples)) {
            expect(error).to.be.an.instanceOf(errors[name as keyof typeof samples]);
            expect(error.name).to.equal(name);
        }

        expect(samples.HaywireBindingNotFoundError.message).to.equal(
            'No existing binding to replace for module: A'
        );
        expect(samples.HaywireDisposerScopeError.message).to.equal(
            'Disposers declared for non-singleton bindings: A'
        );
        expect(samples.HaywireContainerDisposedError.message).to.equal(
            'Container has been disposed'
        );
    });

    test('Request path is not enumerable', () => {
        const path = [identifier<string>('A'), identifier<string>('B')];
        const id = path[1]!;
        for (const error of [
            new errors.HaywireNullResponseError(id, path),
            new errors.HaywireUndefinedResponseError(id, path),
            new errors.HaywireInstanceOfResponseError(id, 1, path),
            new errors.HaywireListResponseError(id, 1, path),
            new errors.HaywireProviderError(id, 1, path),
            new errors.HaywireNotCreatedYetError(id, path),
        ]) {
            expect(error.requestPath).to.equal(path);
            expect(Object.keys(error)).to.not.include('requestPath');
        }
    });

    test('Request path is empty when not created by a request', () => {
        const id = identifier<string>('A');
        for (const error of [
            new errors.HaywireNullResponseError(id),
            new errors.HaywireUndefinedResponseError(id),
            new errors.HaywireInstanceOfResponseError(id, 1),
            new errors.HaywireListResponseError(id, 1),
            new errors.HaywireProviderError(id, 1),
            new errors.HaywireNotCreatedYetError(id),
        ]) {
            expect(error.requestPath).to.deep.equal([]);
        }
    });

    test('Circular dependencies are reported once per cycle', () => {
        const a = identifier<string>('A');
        const b = identifier<string>('B');
        const c = identifier<string>('C');
        // `[a, b]` is `[b, a]` started elsewhere, and a different cycle from `[c, a, b]`, though made of its ids
        const error = new errors.HaywireCircularDependencyError([
            [c, a, b],
            [b, a],
            [a, b],
        ]);
        expect(error.message).to.equal(
            `Circular dependencies detected in container: A->B, A->B->C. ${cycleHint}`
        );
        expect(error.circularChains).to.deep.equal([
            [a, b],
            [a, b, c],
        ]);
    });

    test('Unsafe supplier bindings are kept', () => {
        const output = identifier<string>('A');
        const dependent = identifier<string>('B');
        const unsafeBinding = {
            bindingOutputId: output,
            supplierId: output.supplier(),
            dependentOutputId: dependent,
            asyncChain: [output],
        };
        const error = new errors.HaywireSyncSupplierError([unsafeBinding]);
        expect(error.unsafeSupplierBindings).to.deep.equal([unsafeBinding]);
    });

    test('A missing provider with no dependents names only itself', () => {
        const id = identifier<string>('A');
        expect(new errors.HaywireProviderMissingError([id], new Map([[id, []]]))).to.include({
            message: 'Providers missing for container: A',
        });
    });

    test('Multiple errors keep the first as the cause', () => {
        const first = new Error('<first>');
        expect(new errors.HaywireMultiError([first, new Error('<second>')])).to.include({
            cause: first,
        });
    });

    test('A multi error lists each cause once', () => {
        const first = new Error('<first>');
        const second = new Error('<second>');
        const nested = new errors.HaywireMultiError([first, second]);
        const { causes } = new errors.HaywireMultiError([nested, second, first]);
        expect(causes).to.have.ordered.members([first, second]);
    });

    test('Values that cannot be stringified still produce a message', () => {
        class Foo {
            public readonly foo = true;
        }
        const id = identifier(Foo);
        const circular: Record<string, unknown> = {};
        circular.self = circular;

        for (const [value, described] of [
            [circular, 'object'],
            [1n, 'bigint'],
            [() => {}, 'function'],
            [Object.create(null), '{}'],
            [{ a: 1 }, '{"a":1}'],
            [new Map(), 'Map'],
            [null, 'null'],
        ] as const) {
            expect(new errors.HaywireInstanceOfResponseError(id, value)).to.include({
                message: `Value ${described} returned by provider is not instance of class: Foo`,
            });
        }

        const unprintable: unknown = Object.create(null);
        expect(new errors.HaywireProviderError(id, unprintable)).to.include({
            message: 'Provider for Foo failed: object',
        });
        expect(new errors.HaywireMultiError([unprintable, new Error('<message>'), 123])).to.include(
            {
                message: 'Multiple errors: [object, <message>, 123]',
            }
        );
    });
});
