import type {
    AsyncSupplier,
    Deferred,
    HaywireId,
    HaywireIdType,
    MultiList,
    Supplier,
} from 'haywire';
import type { AbstractPrivateClass } from '#identifier';
import { inspect } from 'node:util';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { identifier } from 'haywire';
import { suite, test } from 'mocha-chain';
import { expandOutputId } from '#identifier';

suite('Generate identifier', () => {
    test('From type parameter', () => {
        interface Foo {
            foo: () => boolean;
            bar: number;
        }

        const id = identifier<Foo>();
        expectTypeOf(id).toEqualTypeOf<
            HaywireId<Foo, null, null, false, false, false, false, false>
        >();
        expect(id.id).to.equal('haywire-id');
        expect(id.construct).to.equal(null);

        const aliasedId = identifier<string>('<custom-name>');
        expect(aliasedId.id).to.equal('<custom-name>');
        expect(id.construct).to.equal(null);

        expect(identifier<string>('').id).to.equal('haywire-id');

        // @ts-expect-error
        identifier<Foo | null>();
        // @ts-expect-error
        identifier<Foo | undefined>();
        // @ts-expect-error
        identifier<Supplier<Foo>>();
        // @ts-expect-error
        identifier<AsyncSupplier<Foo>>();
        // @ts-expect-error
        identifier<Deferred<Foo>>(); // eslint-disable-line @typescript-eslint/no-floating-promises -- Only the type error is under test
        // @ts-expect-error
        identifier<unknown>();
        // @ts-expect-error
        identifier<any>();
        // @ts-expect-error
        identifier<never>();
        // @ts-expect-error
        identifier();
    });

    test('From class', () => {
        class Foo {
            public readonly val: string;
            public constructor(val: string) {
                this.val = val;
            }
        }
        class Bar extends Foo {
            public constructor(val: string) {
                super(val);
            }
        }
        class PrivateBar extends Foo {
            private constructor(val: string) {
                super(val);
            }
        }
        class EmptyBar extends Foo {
            public constructor() {
                super('foo');
            }
        }
        class ExtraBar extends Foo {
            public constructor(val: string, val2: string) {
                super(val + val2);
            }
        }

        const fooId = identifier(Foo);
        expectTypeOf(fooId).toEqualTypeOf<
            HaywireId<Foo, typeof Foo, null, false, false, false, false, false>
        >();
        expect(fooId.id).to.equal('Foo');
        expect(fooId.construct).to.equal(Foo);

        expect(identifier(Foo)).to.equal(fooId);

        identifier<typeof Foo>(Bar);
        identifier<typeof Foo>(EmptyBar);

        const privateBarId = identifier(PrivateBar);
        // @ts-expect-error
        identifier<typeof Foo>(PrivateBar);
        expect(privateBarId.construct).to.equal(PrivateBar);
        expectTypeOf(privateBarId).toEqualTypeOf<
            HaywireId<PrivateBar, AbstractPrivateClass, null, false, false, false, false, false>
        >();

        identifier(ExtraBar);
        // @ts-expect-error
        identifier<typeof Foo>(ExtraBar);

        const unknownConstructor: new () => unknown = EmptyBar;
        // @ts-expect-error
        identifier(unknownConstructor); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
    });

    test('From existing id', () => {
        const id = identifier<string>();

        const dupe = identifier(id);
        expectTypeOf(id).toEqualTypeOf(dupe);

        expect(dupe).to.equal(id);
    });

    test('A class without a name is still named in messages', () => {
        const id = identifier((() => class extends Map {})());
        expect(id.toString()).to.equal('(anonymous class)');
    });

    test('An id of another copy of haywire is refused, rather than taken for a class', () => {
        // What the other copy's class looks like from here: an object that isn't an instance of this one's
        const id = identifier<string>('dbUrl');
        const foreignId = {
            id: id.id,
            construct: null,
            annotations: id.annotations,
            toString: () => id.toString(),
        };
        expect(() => identifier(foreignId as unknown as typeof id)).to.throw(
            TypeError,
            "Expected a class, or an id of this copy of haywire, not dbUrl. An id created by another installed copy of haywire can't be used."
        );
    });
});

suite('annotations', () => {
    interface Foo {
        foo: 123;
    }

    const id = identifier<Foo>();

    test('named', () => {
        const named = id.named('<named>');
        expectTypeOf(named.annotations.named).toEqualTypeOf('<named>' as const);
        expect(named.annotations.named).to.equal('<named>');

        expectTypeOf(id.annotations.named).toEqualTypeOf(null);
        expect(id.annotations.named).to.equal(null);

        expect(id.named('<named>')).to.equal(named);
        expect(named.named('<named>')).to.equal(named);
        expect(id).to.not.equal(named);

        const sym = Symbol('abc');
        const symbolNamed = id.named(sym);

        expectTypeOf(symbolNamed.annotations.named).toEqualTypeOf(sym);
        expect(symbolNamed.annotations.named).to.equal(sym);

        expect(id.named(sym)).to.equal(symbolNamed);
        expect(id.named(Symbol.iterator)).to.not.equal(symbolNamed);
        expect(symbolNamed.named(sym)).to.equal(symbolNamed);
        expect(id).to.not.equal(symbolNamed);
        expect(symbolNamed.named()).to.equal(id);

        expect(named.named('<new-name>')).to.equal(id.named('<new-name>'));

        const removed = named.named();
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);

        // @ts-expect-error
        id.named<'a' | 'b'>('a');
        // @ts-expect-error
        id.named(Symbol('abc'));
        // @ts-expect-error
        id.named(Symbol.for('abc'));
        // @ts-expect-error
        id.named(sym as 'a' | typeof sym);
        // @ts-expect-error
        id.named(sym as typeof sym | typeof Symbol.iterator);
        // @ts-expect-error
        id.named<string>('a');
        // @ts-expect-error
        id.named<symbol>(sym);
    });

    test('Names of different kinds never share an id', () => {
        const forA: unique symbol = Symbol.for('a');
        const forB: unique symbol = Symbol.for('b');
        expect(id.named(forA)).to.not.equal(id.named('sym:a'));
        expect(id.named(forA)).to.not.equal(id.named(forB));
        expect(id.named('null')).to.not.equal(id);

        // A unique symbol is told apart by a count of the symbols named so far (in base 36), far below 1000 here
        const counted = Symbol('counted');
        const symbolNamed = id.named(counted);
        for (let i = 1; i <= 1000; ++i) {
            const stringNamed = id.named(i.toString(36) as 'counted');
            expect(stringNamed).to.not.equal(symbolNamed);
            expect(stringNamed.annotations.named).to.equal(i.toString(36));
        }
    });

    test('list', () => {
        const listId = id.list();
        expectTypeOf<HaywireIdType<typeof listId>>().toEqualTypeOf<MultiList<Foo>>();

        expectTypeOf(listId.annotations.list).toEqualTypeOf(true);
        expect(listId.annotations.list).to.equal(true);
        expect(listId.toString()).to.equal('haywire-id(list)');

        expectTypeOf(id.annotations.list).toEqualTypeOf(false);
        expect(id.annotations.list).to.equal(false);

        expect(id.list(true)).to.equal(listId);
        expect(listId.list(true)).to.equal(listId);
        expect(id.list()).to.equal(listId);
        expect(id).to.not.equal(listId);

        const removed = listId.list(false);
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);

        const multi = id.list('multi');
        expectTypeOf<HaywireIdType<typeof multi>>().toEqualTypeOf<MultiList<Foo>>();
        expectTypeOf(multi.annotations.list).toEqualTypeOf<'multi'>();
        expect(multi.annotations.list).to.equal('multi');

        expect(multi).to.not.equal(listId);
        expect(multi.list('multi')).to.equal(multi);
        expect(multi.list(false)).to.equal(id);
        expect(multi.list()).to.equal(listId);
        expect(multi.toString()).to.equal('haywire-id(list(multi))');
    });

    test('nullable', () => {
        const nullable = id.nullable();
        expectTypeOf<HaywireIdType<typeof nullable>>().toEqualTypeOf<Foo | null>();

        expectTypeOf(nullable.annotations.nullable).toEqualTypeOf(true);
        expect(nullable.annotations.nullable).to.equal(true);

        expectTypeOf(id.annotations.nullable).toEqualTypeOf(false);
        expect(id.annotations.nullable).to.equal(false);

        expect(id.nullable(true)).to.equal(nullable);
        expect(id).to.not.equal(nullable);

        const removed = nullable.nullable(false);
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);

        // @ts-expect-error
        id.nullable(Math.random() < 0.5);
    });

    test('undefinable', () => {
        const undefinable = id.undefinable();
        expectTypeOf<HaywireIdType<typeof undefinable>>().toEqualTypeOf<Foo | undefined>();

        expectTypeOf(undefinable.annotations.undefinable).toEqualTypeOf(true);
        expect(undefinable.annotations.undefinable).to.equal(true);

        expectTypeOf(id.annotations.undefinable).toEqualTypeOf(false);
        expect(id.annotations.undefinable).to.equal(false);

        expect(id.undefinable(true)).to.equal(undefinable);
        expect(id).to.not.equal(undefinable);

        const removed = undefinable.undefinable(false);
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);

        // @ts-expect-error
        id.undefinable(Math.random() < 0.5);
    });

    test('supplier', () => {
        const supplier = id.supplier();
        expectTypeOf<HaywireIdType<typeof supplier>>().toEqualTypeOf<Supplier<Foo>>();

        expectTypeOf(supplier.annotations.supplier).toEqualTypeOf<{
            sync: true;
            propagateScope: boolean;
        }>();
        expect(supplier.annotations.supplier).to.deep.equal({
            sync: true,
            propagateScope: false,
        });

        const asyncSupplier = id.supplier('async');
        expectTypeOf<HaywireIdType<typeof asyncSupplier>>().toEqualTypeOf<AsyncSupplier<Foo>>();

        expectTypeOf(asyncSupplier.annotations.supplier).toEqualTypeOf<{
            sync: false;
            propagateScope: boolean;
        }>();
        expect(asyncSupplier.annotations.supplier).to.deep.equal({
            sync: false,
            propagateScope: false,
        });

        expectTypeOf(id.annotations.supplier).toEqualTypeOf(false);
        expect(id.annotations.supplier).to.equal(false);

        expect(id.supplier(true)).to.equal(supplier);
        expect(id.supplier('async')).to.equal(asyncSupplier);
        expect(id).to.not.equal(supplier);

        const removed = supplier.supplier(false);
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);
        expect(asyncSupplier.supplier(false)).to.equal(id);

        const context = { sync: true, propagateScope: true } as const;
        const propagating = id.supplier(context);
        (context as { propagateScope: boolean }).propagateScope = false;
        expect(propagating.annotations.supplier).to.deep.equal({
            sync: true,
            propagateScope: true,
        });
        expect(id.supplier({ sync: true, propagateScope: true })).to.equal(propagating);

        // @ts-expect-error
        id.supplier(Math.random() < 0.5);
        // @ts-expect-error
        id.supplier('text');
    });

    test('deferred', () => {
        const deferred = id.deferred();
        expectTypeOf<HaywireIdType<typeof deferred>>().toEqualTypeOf<Deferred<Foo>>();

        expectTypeOf(deferred.annotations.deferred).toEqualTypeOf(true);
        expect(deferred.annotations.deferred).to.equal(true);

        expectTypeOf(id.annotations.deferred).toEqualTypeOf(false);
        expect(id.annotations.deferred).to.equal(false);

        expect(id.deferred(true)).to.equal(deferred);
        expect(id).to.not.equal(deferred);

        const removed = deferred.deferred(false);
        expectTypeOf(removed).toEqualTypeOf(id);
        expect(removed).to.equal(id);

        // @ts-expect-error
        id.deferred(Math.random() < 0.5);
    });

    test('baseId', () => {
        expect(id.baseId()).to.equal(id);
        expectTypeOf(id.baseId()).toEqualTypeOf(id);

        const namedId = id.named('<name>');
        expect(namedId.baseId()).to.equal(id.named('<name>'));
        expectTypeOf(namedId.baseId()).toEqualTypeOf(namedId);

        const allId = id.nullable().undefinable().supplier().deferred();
        expect(allId.baseId()).to.equal(id);
        expectTypeOf(allId.baseId()).toEqualTypeOf(id);

        const listId = id.list('multi');
        expect(listId.baseId()).to.equal(id.list());
        expectTypeOf(listId.baseId()).toEqualTypeOf(id.list(true));
    });

    test('all', () => {
        const all = id.named('<name>').nullable().undefinable().list().supplier().deferred();
        const allOrder = id.deferred().supplier().list().undefinable().nullable().named('<name>');
        expectTypeOf(allOrder).toEqualTypeOf(all);
        expect(allOrder).to.equal(all);
        expect(all.toString()).to.equal(
            'haywire-id(named: <name>, list, nullable, undefinable, supplier(sync), deferred)'
        );

        expectTypeOf<HaywireIdType<typeof all>>().toEqualTypeOf<
            Deferred<Supplier<MultiList<Foo | null | undefined>>>
        >();

        const reversed = all
            .named()
            .nullable(false)
            .undefinable(false)
            .list(false)
            .supplier(false)
            .deferred(false);
        expect(reversed).to.equal(id);
        expect(reversed.toString()).to.equal('haywire-id');

        expectTypeOf<HaywireIdType<typeof reversed>>().toEqualTypeOf<Foo>();
    });
});

test('expandOutputId', () => {
    const id = identifier<string>();
    expect(expandOutputId(id)).to.deep.equal(
        new Set([id, id.nullable(), id.undefinable(), id.nullable().undefinable()])
    );

    const numId = identifier<number>();
    expect(expandOutputId(numId.nullable())).to.deep.equal(
        new Set([numId.nullable(), numId.nullable().undefinable()])
    );
});

test('Node inspects ids by name', () => {
    class Foo {
        public readonly foo = true;
    }
    const id = identifier(Foo).named('foo').nullable();
    expect(inspect(id)).to.equal('HaywireId<Foo(named: foo, nullable)>');
    expect(inspect({ ids: [id] })).to.equal('{ ids: [ HaywireId<Foo(named: foo, nullable)> ] }');
});
