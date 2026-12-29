import type { AsyncSupplier, Deferred, HaywireIdType, MultiList, Supplier } from 'haywire';
import { setTimeout } from 'node:timers/promises';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    bind,
    Container,
    createContainer,
    createContainerFactory,
    createModule,
    eagerRequestScope,
    eagerSingletonScope,
    HaywireContainerValidationError,
    HaywireModuleValidationError,
    identifier,
    isolatedRequestScope,
    isSyncContainer,
    requestScope,
    singletonScope,
    SyncContainer,
    transientScope,
} from 'haywire';
import { beforeEach, suite, test } from 'mocha-chain';
import { InstanceBinding, TempBinding } from '#binding';
import { addBoundInstances } from '#container';
import {
    HaywireCircularDependencyError,
    HaywireInstanceOfResponseError,
    HaywireListResponseError,
    HaywireMultiError,
    HaywireNullResponseError,
    HaywireProviderError,
    HaywireProviderMissingError,
    HaywireSyncSupplierError,
    HaywireUndefinedResponseError,
} from '#errors';

// The fix `HaywireCircularDependencyError` suggests, after the cycles
const cycleHint =
    'A cycle needs a dependency marked `.deferred()`, and one that closes through a supplier also needs a singleton on it, or a request scope with every supplier on it propagating scope';

const catchThrown = async (fn: () => unknown): Promise<unknown> => {
    try {
        await fn();
    } catch (err) {
        return err;
    }
    throw new Error('Did not throw');
};

/**
 * Collect unhandled rejections for the duration of each test in the calling suite, in place of the
 * existing listeners (restored afterwards). Node reports them once the microtask queue drains, so a
 * test waits a macrotask (`setTimeout(0)`) before asserting none were collected.
 *
 * @returns chain whose tests receive the collected rejections
 */
const trackUnhandledRejections = () => {
    const withUnhandled = beforeEach(() => {
        const unhandled: unknown[] = [];
        const onUnhandled = (reason: unknown): void => {
            unhandled.push(reason);
        };
        const existingListeners = process.listeners('unhandledRejection');
        process.removeAllListeners('unhandledRejection');
        process.on('unhandledRejection', onUnhandled);
        return { existingListeners, onUnhandled, unhandled };
    });

    withUnhandled.afterEach(({ existingListeners, onUnhandled }) => {
        process.off('unhandledRejection', onUnhandled);
        for (const listener of existingListeners) {
            process.on('unhandledRejection', listener);
        }
    });

    return withUnhandled;
};

suite('container', () => {
    class TrackParams {
        public readonly params: unknown[];
        public constructor(...params: unknown[]) {
            this.params = params;
        }
    }

    class A extends TrackParams {
        public readonly a = 'a';
    }
    class B extends TrackParams {
        public readonly b = 'b';
    }
    class C extends TrackParams {
        public readonly c = 'c';
    }
    class D extends TrackParams {
        public readonly d = 'd';
    }
    class E extends TrackParams {
        public readonly e = 'e';
    }
    class F extends TrackParams {
        public readonly f = 'f';
    }

    class LinkedList {
        public next: LinkedList | null | undefined;
        public constructor(next: LinkedList | null | undefined) {
            this.next = next;
        }
    }

    class Chicken {
        public readonly egg: Egg | null;
        public constructor(egg: Egg | null) {
            this.egg = egg;
        }
    }
    class Egg {
        public readonly chicken: Chicken | null;
        public constructor(chicken: Chicken | null) {
            this.chicken = chicken;
        }
    }

    test('SyncContainer', async () => {
        const c = new C();

        const module = createModule(bind(A).withDependencies([B, D]).withConstructorProvider())
            .addBinding(bind(B).withDependencies([C, D]).withConstructorProvider())
            .addBinding(bind(C).withInstance(c))
            .addBinding(bind(D).withConstructorFactory().scoped(requestScope));

        const container = createContainer(module);
        expect(container).to.be.an.instanceOf(SyncContainer);
        expect(isSyncContainer(container)).to.equal(true);

        const a = container.get(A);
        expectTypeOf(a).toEqualTypeOf<A>();
        expect(a).to.be.an.instanceOf(A);
        expect(a.params[0]).to.be.an.instanceOf(B);
        expect(a.params[1]).to.be.an.instanceOf(D);

        expect(container.get(C)).to.equal(c);

        expect((a.params[0] as B).params[0]).to.equal(c);
        expect((a.params[0] as B).params[1]).to.be.instanceOf(D);
        expect((a.params[0] as B).params[1]).to.equal(a.params[1]);

        expect(container.get(A)).to.not.equal(a);
        expect(container.get(A).params[1]).to.not.equal(a.params[1]);

        expect(await container.getAsync(A)).to.be.an.instanceOf(A);
        expect(await container.getAsync(C)).to.equal(c);

        // Idempotent
        container.check();
        container.wire();
        container.preload();
        await container.preloadAsync();
    });

    test('Container', async () => {
        const module = createModule(bind(A).withDependencies([B, D]).withConstructorProvider())
            .addBinding(
                bind(B)
                    .withDependencies([C, D])
                    .withAsyncProvider(async (...params) => new B(...params))
            )
            .addBinding(
                bind(C)
                    .withAsyncFactory(() => new C())
                    .scoped(singletonScope)
            )
            .addBinding(bind(D).withConstructorFactory().scoped(requestScope));

        const container = createContainer(module);
        expect(container).to.be.an.instanceOf(Container);
        expect(container).to.not.be.an.instanceOf(SyncContainer);
        expectTypeOf(container).not.toHaveProperty('getSync');
        expect(isSyncContainer(container)).to.equal(false);

        const a1 = await container.getAsync(A);
        expectTypeOf(a1).toEqualTypeOf<A>();
        expect(a1).to.be.an.instanceOf(A);
        expect(a1.params[0]).to.be.an.instanceOf(B);
        expect(a1.params[1]).to.be.an.instanceOf(D);

        const c = await container.getAsync(identifier(C).nullable().undefinable());
        expectTypeOf(c).toEqualTypeOf<C | null | undefined>();
        expect(c).to.be.an.instanceOf(C);

        expect(await container.getAsync(C)).to.equal(c);

        expect(await createContainer(module).getAsync(C)).to.not.equal(c);

        expect((a1.params[0] as B).params[0]).to.equal(c);
        expect((a1.params[0] as B).params[1]).to.be.instanceOf(D);
        expect((a1.params[0] as B).params[1]).to.equal(a1.params[1]);

        expect(await container.getAsync(A)).to.not.equal(a1);
        const a2 = await container.getAsync(A);
        expect(a2.params[1]).to.not.equal(a1.params[1]);

        expect(await container.getAsync(A)).to.be.an.instanceOf(A);
        expect(await container.getAsync(C)).to.equal(c);

        // Idempotent
        container.check();
        container.wire();
        await container.preloadAsync();
    });

    suite('Validation failures', () => {
        test('Missing provider reports every binding that needs it', async () => {
            const urlId = identifier<string>('DB_URL');
            const module = createModule(
                bind(A).withDependencies([urlId]).withConstructorProvider()
            ).addBinding(
                bind(B)
                    .withDependencies([urlId.supplier(), identifier(C).nullable()])
                    .withConstructorProvider()
            );

            const thrown = await catchThrown(() => {
                // @ts-expect-error
                createContainer(module).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
            });
            expect(thrown).to.be.instanceOf(HaywireProviderMissingError).and.contains({
                message:
                    'Providers missing for container: C(nullable) (needed by B), DB_URL (needed by A, B)',
            });
            const { dependencyIds, dependentIds } = thrown as HaywireProviderMissingError;
            expect(dependencyIds).to.deep.equal([urlId, identifier(C).nullable()]);
            expect(dependentIds.get(urlId)).to.deep.equal([identifier(A), identifier(B)]);
        });

        test('No dependency defined', () => {
            class Simple {
                public readonly foo: number = 1;
            }
            class Similar {
                public readonly foo: number = 2;
            }
            class Different {
                public readonly simple: Simple;
                public constructor(simple: Simple) {
                    this.simple = simple;
                }
            }

            const container = createContainer(
                createModule(
                    bind(Different).withConstructorProvider().withDependencies([Similar])
                ).addBinding(bind(Simple).withConstructorFactory())
            );

            expect(() => {
                container.wire();
            }).to.throw(
                HaywireContainerValidationError,
                'Providers missing for container: Similar'
            );
        });

        test('A class that can only be created by its binding can be requested', async () => {
            abstract class Shape {
                public abstract readonly sides: number;
            }
            class Square extends Shape {
                public readonly sides = 4;
            }
            class Registry {
                readonly #names: readonly string[];

                private constructor(names: readonly string[]) {
                    this.#names = names;
                }

                public static create(): Registry {
                    return new Registry(['<name>']);
                }

                public get size(): number {
                    return this.#names.length;
                }
            }
            abstract class Unbound {
                public abstract readonly unbound: true;
            }
            const container = createContainer(
                createModule(bind(Shape).withFactory(() => new Square())).addBinding(
                    bind(Registry).withFactory(() => Registry.create())
                )
            );

            const shape = container.get(Shape);
            expectTypeOf(shape).toEqualTypeOf<Shape>();
            expect(shape.sides).to.equal(4);
            const registry = await container.getAsync(Registry);
            expectTypeOf(registry).toEqualTypeOf<Registry>();
            expect(registry.size).to.equal(1);

            // @ts-expect-error
            expect(() => container.get(Unbound)).to.throw(HaywireProviderMissingError);
        });

        suite('Non-existent output is requested', () => {
            const aId = identifier<A>();
            const module = createModule(bind(aId).withFactory(() => new A())).addBinding(
                bind(identifier(B)).withFactory(() => new B())
            );

            test('sync', () => {
                const syncContainer = createContainer(module);
                syncContainer.preload();

                expect(() => {
                    // @ts-expect-error
                    syncContainer.get(A);
                }).to.throw(HaywireContainerValidationError, 'Providers missing for container: A');

                expect(() => {
                    // @ts-expect-error
                    syncContainer.get(identifier<B>());
                }).to.throw(
                    HaywireContainerValidationError,
                    'Providers missing for container: haywire-id'
                );
            });

            test('async', async () => {
                const asyncContainer = createContainer(
                    module.addBinding(bind(C).withAsyncFactory(() => new C()))
                );
                await asyncContainer.preloadAsync();

                const thrown: unknown = await expect(
                    // @ts-expect-error
                    asyncContainer.getAsync(A)
                ).to.be.rejectedWith(HaywireContainerValidationError);
                expect(thrown)
                    .to.have.property('message')
                    .that.includes('Providers missing for container: A');

                const thrownById: unknown = await expect(
                    // @ts-expect-error
                    asyncContainer.getAsync(identifier<B>())
                ).to.be.rejectedWith(HaywireContainerValidationError);
                expect(thrownById)
                    .to.have.property('message')
                    .that.includes('Providers missing for container: haywire-id');
            });
        });

        suite('Circular dependencies', () => {
            test('Direct dependency', () => {
                const container = createContainer(
                    createModule(
                        bind(identifier(LinkedList).undefinable())
                            .withDependencies([identifier(LinkedList).nullable().undefinable()])
                            .withAsyncProvider(async next => new LinkedList(next))
                    )
                        .addBinding(
                            bind(Chicken).withDependencies([Egg, B]).withConstructorProvider()
                        )
                        .addBinding(bind(Egg).withDependencies([Chicken]).withConstructorProvider())
                        .addBinding(bind(A).withDependencies([Chicken]).withConstructorProvider())
                        .addBinding(bind(B).withConstructorFactory())
                );
                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: [
                            'Circular dependencies detected in container:',
                            `${['Chicken->Egg', 'LinkedList(nullable, undefinable)'].join(', ')}.`,
                            cycleHint,
                        ].join(' '),
                    });
            });

            test('Depends on supplier', () => {
                const container = createContainer(
                    createModule(
                        bind(identifier(LinkedList).undefinable())
                            .withDependencies([
                                identifier(LinkedList).undefinable().supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                            ])
                            .withProvider(next => new LinkedList(next()))
                            .scoped(requestScope)
                    )
                        .addBinding(
                            bind(Egg)
                                .withProvider(
                                    (chickenSupplier: Supplier<Chicken>) =>
                                        new Egg(chickenSupplier())
                                )
                                .withDependencies([identifier(Chicken).supplier()])
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(Chicken).withDependencies([Egg, B]).withConstructorProvider()
                        )
                        .addBinding(
                            bind(Chicken)
                                .withDependencies([
                                    identifier(Egg).supplier('async').named('AsyncSupplier'),
                                ])
                                .withAsyncProvider(
                                    async eggSupplier => new Chicken(await eggSupplier())
                                )
                                .named('AsyncSupplier')
                        )
                        .addBinding(
                            bind(identifier(Egg).named('AsyncSupplier'))
                                .withDependencies([identifier(Chicken).named('AsyncSupplier')])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(A)
                                .withDependencies([
                                    B,
                                    Chicken,
                                    identifier(LinkedList).undefinable(),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(bind(B).withConstructorFactory())
                );
                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: [
                            'Circular dependencies detected in container:',
                            `${[
                                'Chicken(named: AsyncSupplier)->Egg(named: AsyncSupplier, supplier(async))',
                                'Chicken(supplier(sync))->Egg',
                                'LinkedList(undefinable, supplier(sync, propagating))',
                            ].join(', ')}.`,
                            cycleHint,
                        ].join(' '),
                    });
            });

            test('Suppliers do not propagate request scope', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred()])
                            .withConstructorProvider()
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([
                                    // Propagates scope, but no request scope
                                    identifier(A).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                    identifier(C).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([
                                    identifier(A),
                                    identifier(D),
                                    identifier(E).supplier('async'),
                                ])
                                .withConstructorProvider()
                                .scoped(requestScope)
                        )
                        .addBinding(
                            // Propagates scope, but uses isolated request scope
                            bind(D)
                                .withDependencies([
                                    identifier(A).supplier({
                                        sync: true,
                                        propagateScope: true,
                                    }),
                                ])
                                .withConstructorProvider()
                                .scoped(isolatedRequestScope)
                        )
                        .addBinding(bind(E).withDependencies([A, F]).withConstructorProvider())
                        .addBinding(
                            bind(F)
                                .withDependencies([A])
                                .withConstructorProvider()
                                .scoped(eagerSingletonScope)
                        )
                );

                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: [
                            'Circular dependencies detected in container:',
                            `${[
                                'A->B(deferred)->C(supplier(async, propagating))->E(supplier(async))',
                                'A(supplier(async, propagating))->B(deferred)',
                                'A(supplier(sync, propagating))->B(deferred)->C(supplier(async, propagating))->D',
                            ].join(', ')}.`,
                            cycleHint,
                        ].join(' '),
                    });
            });

            test('Contains some acceptable loops', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred()])
                            .withConstructorProvider()
                            .scoped(singletonScope)
                    )
                        .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                        .addBinding(
                            bind(C)
                                .withDependencies([
                                    identifier(B).nullable().deferred(),
                                    identifier(D).deferred(),
                                    identifier(E).supplier(),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(bind(D).withDependencies([A]).withConstructorProvider())
                        .addBinding(
                            bind(E)
                                .withDependencies([
                                    identifier(A).supplier(),
                                    identifier(B).undefinable(),
                                ])
                                .withConstructorProvider()
                        )
                );

                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: `Circular dependencies detected in container: B(undefinable)->C->E(supplier(sync)). ${cycleHint}`,
                    });
            });

            test('Through a later element of a list', () => {
                const listId = identifier<number>().named('list').list();
                const container = createContainer(
                    createModule(bind(listId).withFactory(() => 1))
                        .addBinding(
                            bind(listId)
                                .withDependencies([A])
                                .withProvider(() => 2)
                        )
                        .addBinding(bind(A).withDependencies([listId]).withConstructorProvider())
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: `Circular dependencies detected in container: A->haywire-id(named: list, list). ${cycleHint}`,
                    });
            });

            test('Through several elements of a list', () => {
                const listId = identifier<number>().named('list').list();
                const container = createContainer(
                    createModule(
                        bind(listId)
                            .withDependencies([A])
                            .withProvider(() => 1)
                    )
                        .addBinding(
                            bind(listId)
                                .withDependencies([D])
                                .withProvider(() => 2)
                        )
                        .addBinding(bind(A).withDependencies([listId]).withConstructorProvider())
                        .addBinding(bind(D).withDependencies([listId]).withConstructorProvider())
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireCircularDependencyError)
                    .that.contains({
                        message: `Circular dependencies detected in container: A->haywire-id(named: list, list), D->haywire-id(named: list, list). ${cycleHint}`,
                    });
            });
        });

        suite('Sync providers', () => {
            test('Provider is async', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier(),
                                identifier(C).supplier(),
                                identifier(E).supplier(),
                            ])
                            .withConstructorProvider()
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([])
                                .withAsyncProvider(async () => new B())
                        )
                        .addBinding(bind(C).withDependencies([D]).withConstructorProvider())
                        .addBinding(
                            bind(D)
                                .withAsyncProvider(() => new D())
                                .withDependencies([])
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([identifier(F).deferred()])
                                .withProvider(() => new E())
                        )
                        .addBinding(
                            bind(F)
                                .withAsyncProvider(() => new F())
                                .withDependencies([])
                        )
                );

                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message: [
                            'Binding has dependency on synchronous supplier that must be async:',
                            [
                                '[output id: B, dependency supplier id: B(supplier(sync)), needed by: A, async: B]',
                                '[output id: C, dependency supplier id: C(supplier(sync)), needed by: A, async: C->D]',
                                '[output id: E, dependency supplier id: E(supplier(sync)), needed by: A, async: E->F]',
                            ].join(', '),
                        ].join(' '),
                    });
            });

            test('Singletons are not eager', async () => {
                const container = createContainer(
                    createModule(bind(A).withDependencies([B, C, D, E]).withConstructorProvider())
                        .addBinding(
                            bind(B)
                                .withDependencies([])
                                .withAsyncProvider(async () => new B())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([D])
                                .withAsyncProvider(() => new C())
                                .scoped(requestScope)
                        )
                        .addBinding(
                            bind(D)
                                .withAsyncProvider(async () => new D())
                                .withDependencies([])
                                .scoped(eagerRequestScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([
                                    identifier(B).supplier(),
                                    identifier(C).supplier({
                                        sync: true,
                                        propagateScope: true,
                                    }),
                                    identifier(D).supplier({
                                        sync: true,
                                        propagateScope: false,
                                    }),
                                ])
                                .withConstructorProvider()
                        )
                );

                expect(() => {
                    container.wire();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message: [
                            'Binding has dependency on synchronous supplier that must be async:',
                            [
                                '[output id: B, dependency supplier id: B(supplier(sync)), needed by: E, async: B]',
                                '[output id: C, dependency supplier id: C(supplier(sync, propagating)), needed by: E, async: C]',
                                '[output id: D, dependency supplier id: D(supplier(sync)), needed by: E, async: D]',
                            ].join(', '),
                        ].join(' '),
                    });
            });

            test('A supplied binding may depend on async suppliers', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).supplier()])
                            .withConstructorProvider()
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([
                                    identifier(C).supplier('async'),
                                    identifier(C).supplier({ sync: false, propagateScope: true }),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(C)
                                .withAsyncProvider(async () => new C())
                                .withDependencies([])
                        )
                );

                container.check();
            });

            test('A new request can not rely on an eager request reached through a propagating supplier', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).supplier()])
                            .withConstructorProvider()
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([
                                    identifier(C).supplier({ sync: true, propagateScope: true }),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(C)
                                .withAsyncProvider(async () => new C())
                                .withDependencies([])
                                .scoped(eagerRequestScope)
                        )
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: B, dependency supplier id: B(supplier(sync)), needed by: A, async: B->C]',
                    });
            });

            test('A propagating supplier of an async binding', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier({ sync: true, propagateScope: true }),
                            ])
                            .withConstructorProvider()
                    ).addBinding(
                        bind(B)
                            .withAsyncProvider(async () => new B())
                            .withDependencies([])
                    )
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: B, dependency supplier id: B(supplier(sync, propagating)), needed by: A, async: B]',
                    });
            });

            test('A propagating supplier can rely on eager requests', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier({ sync: true, propagateScope: true }),
                            ])
                            .withConstructorProvider()
                    ).addBinding(
                        bind(B)
                            .withAsyncProvider(async () => new B())
                            .withDependencies([])
                            .scoped(eagerRequestScope)
                    )
                );

                container.check();
            });

            test('A supplier scoped binding can not rely on eager requests', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier({ sync: true, propagateScope: true }),
                            ])
                            .withConstructorProvider()
                            .scoped(isolatedRequestScope)
                    ).addBinding(
                        bind(B)
                            .withAsyncProvider(async () => new B())
                            .withDependencies([])
                            .scoped(eagerRequestScope)
                    )
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: B, dependency supplier id: B(supplier(sync, propagating)), needed by: A, async: B]',
                    });
            });

            test('An async supplier of the same binding does not hide a sync one', () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(C).supplier({ sync: true, propagateScope: true }),
                            ])
                            .withConstructorProvider()
                            .scoped(isolatedRequestScope)
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([
                                    identifier(C).supplier('async'),
                                    identifier(C).supplier({ sync: false, propagateScope: true }),
                                ])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(C)
                                .withAsyncProvider(async () => new C())
                                .withDependencies([])
                        )
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: C, dependency supplier id: C(supplier(sync, propagating)), needed by: A, async: C]',
                    });
            });

            test('Every element of a list dependency is checked', () => {
                const listId = identifier<number>().named('list').list();
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).supplier()])
                            .withConstructorProvider()
                    )
                        .addBinding(bind(B).withDependencies([listId]).withConstructorProvider())
                        .addBinding(bind(listId).withFactory(() => 1))
                        .addBinding(bind(listId).withAsyncFactory(async () => 2))
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: B, dependency supplier id: B(supplier(sync)), needed by: A, async: B->haywire-id(named: list, list)]',
                    });
            });

            test('Reports the async element of a list that depends on itself, not its siblings', () => {
                const listId = identifier<number>().named('list').list();
                const container = createContainer(
                    createModule(
                        bind(A).withDependencies([listId.supplier()]).withConstructorProvider()
                    )
                        .addBinding(
                            bind(listId)
                                .withDependencies([listId.deferred()])
                                .withProvider(() => 1)
                                .scoped(singletonScope)
                        )
                        .addBinding(bind(listId).withAsyncFactory(async () => 2))
                );

                expect(() => {
                    container.check();
                })
                    .to.throw(HaywireSyncSupplierError)
                    .that.contains({
                        message:
                            'Binding has dependency on synchronous supplier that must be async: [output id: haywire-id(named: list, list), dependency supplier id: haywire-id(named: list, list, supplier(sync)), needed by: A, async: haywire-id(named: list, list)]',
                    });
            });

            suite('Lists exactly the unsafe suppliers', () => {
                const asyncId = identifier<number>().named('async');
                const propagatingId = asyncId.supplier({ sync: true, propagateScope: true });
                const continuedId = identifier<number>().named('continued');
                const isolatedId = identifier<number>().named('isolated');
                const newRequestId = identifier<number>().named('new-request');

                test('Not a propagating supplier that continues the request', () => {
                    const container = createContainer(
                        createModule(
                            bind(isolatedId)
                                .withDependencies([propagatingId])
                                .withProvider(supplier => supplier())
                                .scoped(isolatedRequestScope)
                        )
                            .addBinding(
                                bind(continuedId)
                                    .withDependencies([propagatingId])
                                    .withProvider(supplier => supplier())
                            )
                            .addBinding(
                                bind(asyncId)
                                    .withAsyncFactory(async () => 1)
                                    .scoped(eagerRequestScope)
                            )
                    );

                    // Only the isolated binding starts a request where `asyncId` isn't created yet
                    expect(() => {
                        container.check();
                    })
                        .to.throw(HaywireSyncSupplierError)
                        .with.property('unsafeSupplierBindings')
                        .that.deep.equals([
                            {
                                bindingOutputId: asyncId,
                                supplierId: propagatingId,
                                dependentOutputId: isolatedId,
                                asyncChain: [asyncId],
                            },
                        ]);
                });

                test('Every supplier of an unsafe binding, whatever its kind', () => {
                    const container = createContainer(
                        createModule(
                            bind(newRequestId)
                                .withDependencies([asyncId.supplier()])
                                .withProvider(supplier => supplier())
                        )
                            .addBinding(
                                bind(continuedId)
                                    .withDependencies([propagatingId])
                                    .withProvider(supplier => supplier())
                            )
                            .addBinding(bind(asyncId).withAsyncFactory(async () => 1))
                    );

                    expect(() => {
                        container.check();
                    })
                        .to.throw(HaywireSyncSupplierError)
                        .with.property('unsafeSupplierBindings')
                        .that.deep.equals([
                            {
                                bindingOutputId: asyncId,
                                supplierId: propagatingId,
                                dependentOutputId: continuedId,
                                asyncChain: [asyncId],
                            },
                            {
                                bindingOutputId: asyncId,
                                supplierId: asyncId.supplier(),
                                dependentOutputId: newRequestId,
                                asyncChain: [asyncId],
                            },
                        ]);
                });
            });
        });

        suite('Response validation', () => {
            test('Returns null', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([B, identifier(C).undefinable()])
                            .withConstructorProvider()
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([])
                                .withProvider(() => null as unknown as B)
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([])
                                .withProvider(() => null as unknown as C)
                                .scoped(requestScope)
                        )
                );

                container.preload();

                expect(() => container.get(A))
                    .to.throw(HaywireNullResponseError)
                    .that.contains({
                        message:
                            'Null value returned for non-nullable provider: B (requested via A -> B)',
                    });

                const thrown: unknown = await expect(container.getAsync(A)).to.be.rejectedWith(
                    HaywireNullResponseError
                );
                expect(thrown).to.include({
                    message:
                        'Null value returned for non-nullable provider: B (requested via A -> B)',
                });

                const asyncContainer = createContainer(
                    createModule(
                        bind(D)
                            .withAsyncFactory(() => null as unknown as D)
                            .undefinable()
                            .scoped(eagerSingletonScope)
                    )
                );
                asyncContainer.wire();

                const preloadThrown: unknown = await expect(
                    asyncContainer.preloadAsync()
                ).to.be.rejectedWith(HaywireNullResponseError);
                expect(preloadThrown).to.include({
                    message: 'Null value returned for non-nullable provider: D(undefinable)',
                });
            });

            test('Returns undefined', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                B,
                                identifier(B).named('sync'),
                                identifier(C).nullable(),
                            ])
                            .withAsyncProvider(() => new A())
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([])
                                .withAsyncProvider(async () => undefined as unknown as B)
                        )
                        .addBinding(
                            bind(B)
                                .withFactory(() => undefined as unknown as B)
                                .named('sync')
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([identifier(D).undefinable(), E])
                                .withConstructorProvider()
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([])
                                .withProvider(() => null as unknown as D)
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([])
                                .withAsyncProvider(async () => {
                                    throw '<ERROR>';
                                })
                                .scoped(singletonScope)
                        )
                );

                await container.preloadAsync();

                const thrown: unknown = await expect(container.getAsync(A)).to.be.rejectedWith(
                    HaywireMultiError
                );
                expect(thrown).to.include({
                    message: [
                        'Multiple errors: [',
                        [
                            'Undefined value returned for non-undefinable provider: B (requested via A -> B)',
                            'Undefined value returned for non-undefinable provider: B(named: sync) (requested via A -> B(named: sync))',
                            'Null value returned for non-nullable provider: D (requested via A -> C(nullable) -> D(undefinable))',
                            'Provider for E failed (requested via A -> C(nullable) -> E): <ERROR>',
                        ].join(', '),
                        ']',
                    ].join(''),
                });
            });

            test('Returns wrong instanceof', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).nullable().undefinable().supplier({
                                    sync: false,
                                    propagateScope: true,
                                }),
                            ])
                            .withConstructorProvider()
                            .scoped(singletonScope)
                    )
                        .addBinding(bind(B).withDependencies([C, D]).withConstructorProvider())
                        .addBinding(bind(C).withDependencies([D]).withConstructorProvider())
                        .addBinding(
                            bind(D)
                                .withDependencies([])
                                .withProvider(() => new E() as unknown as D)
                                .scoped(requestScope)
                        )
                );

                await container.preloadAsync();

                const a = container.get(A);
                const bSupplier = a.params[0] as AsyncSupplier<B | null | undefined>;

                const settled = await Promise.allSettled([bSupplier(), bSupplier()] as const);
                expect(settled.every(result => result.status === 'rejected')).to.equal(true);
                const failures = settled as [PromiseRejectedResult, PromiseRejectedResult];
                expect(failures[0].reason)
                    .to.be.an.instanceOf(HaywireInstanceOfResponseError)
                    .that.contains({
                        message:
                            'Value E returned by provider is not instance of class: D (requested via A -> B(nullable, undefinable, supplier(async, propagating)) -> C -> D)',
                    });
                expect(failures[1].reason)
                    .to.be.an.instanceOf(HaywireInstanceOfResponseError)
                    .that.contains({
                        message:
                            'Value E returned by provider is not instance of class: D (requested via A -> B(nullable, undefinable, supplier(async, propagating)) -> C -> D)',
                    });
                // Sync error -> no caching
                expect(failures[0].reason !== failures[1].reason).to.equal(true);

                const thrown: unknown = await expect(bSupplier()).to.be.rejectedWith(
                    HaywireInstanceOfResponseError
                );
                expect(thrown).to.not.equal(failures[0].reason);

                const failedContainer = createContainer(
                    createModule(
                        bind(D)
                            .withDependencies([E])
                            .withAsyncProvider(() => ({ d: false }) as unknown as D)
                            .scoped(eagerSingletonScope)
                    ).addBinding(bind(E).withConstructorFactory())
                );
                failedContainer.wire();
                const preloadThrown: unknown = await expect(
                    failedContainer.preloadAsync()
                ).to.be.rejectedWith(HaywireInstanceOfResponseError);
                expect(preloadThrown).to.include({
                    message: 'Value {"d":false} returned by provider is not instance of class: D',
                });
                await expect(failedContainer.getAsync(E)).to.be.rejectedWith(
                    HaywireInstanceOfResponseError
                );
            });

            test('Binding allows more than was requested', async () => {
                const id = identifier<number>('count');
                const container = createContainer(
                    createModule(bind(id.nullable().undefinable()).withInstance(null))
                );

                expect(() => {
                    // @ts-expect-error
                    container.get(id.nullable());
                })
                    .to.throw(HaywireProviderMissingError)
                    .that.contains({
                        message:
                            'Providers missing for container: count(nullable) (only bound as count(nullable, undefinable))',
                    });
                await expect(
                    // @ts-expect-error
                    container.getAsync(id)
                ).to.be.rejectedWith('(only bound as count(nullable, undefinable))');
            });

            test('Only some elements of a list allow more than was requested', () => {
                const id = identifier<number>('count').list();
                const container = createContainer(
                    createModule(bind(id).withInstance(1))
                        .addBinding(bind(id.nullable()).withInstance(null))
                        .addBinding(bind(id.undefinable()).withInstance(undefined))
                );

                expect(() => {
                    // @ts-expect-error
                    container.get(id);
                })
                    .to.throw(HaywireProviderMissingError)
                    .that.contains({
                        message:
                            'Providers missing for container: count(list) (only bound as count(list, nullable), count(list, undefinable))',
                    });
            });

            test('Binding does not exist', async () => {
                const container = createContainer(
                    createModule(bind(identifier<123>()).withInstance(123))
                );

                expect(() => container.get(identifier<123>('custom-name')))
                    .to.throw(HaywireProviderMissingError)
                    .that.contains({
                        message: 'Providers missing for container: custom-name',
                    });
                await expect(container.getAsync(identifier<123>())).to.be.rejectedWith(
                    HaywireProviderMissingError
                );

                const error = await catchThrown(() => container.get(identifier<123>()));
                expect((error as HaywireProviderMissingError).laxerIds).to.deep.equal(new Map());
            });

            suite('Provider errors', () => {
                class MissingEnvError extends Error {
                    public override name = 'MissingEnvError';
                }
                const urlId = identifier<string>('DB_URL');
                const throwingModule = createModule(
                    bind(A).withDependencies([B]).withConstructorProvider()
                )
                    .addBinding(bind(B).withDependencies([urlId]).withConstructorProvider())
                    .addBinding(
                        bind(urlId).withFactory(() => {
                            throw new MissingEnvError('DB_URL is missing');
                        })
                    );

                test('Sync provider', async () => {
                    const thrown = await catchThrown(() => createContainer(throwingModule).get(A));
                    expect(thrown).to.be.instanceOf(HaywireProviderError).and.contains({
                        message:
                            'Provider for DB_URL failed (requested via A -> B -> DB_URL): DB_URL is missing',
                    });
                    const { cause, outputId, requestPath } = thrown as HaywireProviderError;
                    expect(cause).to.be.instanceOf(MissingEnvError);
                    expect(outputId).to.equal(urlId);
                    expect(requestPath).to.deep.equal([identifier(A), identifier(B), urlId]);
                });

                test('Async provider', async () => {
                    const cause = new MissingEnvError('DB_URL is missing');
                    const container = createContainer(
                        throwingModule.replaceBinding(
                            bind(urlId).withAsyncFactory(async () => {
                                throw cause;
                            })
                        )
                    );
                    const thrown = await catchThrown(async () => container.getAsync(A));
                    expect(thrown).to.be.instanceOf(HaywireProviderError).and.contains({
                        message:
                            'Provider for DB_URL failed (requested via A -> B -> DB_URL): DB_URL is missing',
                    });
                    expect((thrown as HaywireProviderError).cause).to.equal(cause);
                });

                test('Thrown values that are not errors', async () => {
                    for (const [value, message] of [
                        ['oops', 'oops'],
                        [123, '123'],
                        // No `toString()`
                        [Object.create(null), 'object'],
                    ] as const) {
                        const container = createContainer(
                            createModule(
                                bind(A).withFactory(() => {
                                    throw value;
                                })
                            )
                        );
                        const thrown = await catchThrown(() => container.get(A));
                        expect(thrown).to.contains({
                            message: `Provider for A failed: ${message}`,
                        });
                        expect((thrown as HaywireProviderError).cause).to.equal(value);
                    }
                });

                test('Errors from Haywire are not wrapped again', async () => {
                    const container = createContainer(
                        createModule(
                            bind(A)
                                .withDependencies([identifier(B).supplier()])
                                .withProvider(supplyB => new A(supplyB()))
                        )
                            .addBinding(bind(B).withDependencies([urlId]).withConstructorProvider())
                            .addBinding(
                                bind(urlId).withFactory(() => {
                                    throw new MissingEnvError('DB_URL is missing');
                                })
                            )
                    );
                    const thrown = await catchThrown(() => container.get(A));
                    // Thrown by the supplier, so the path continues through it
                    expect(thrown).to.contains({
                        message:
                            'Provider for DB_URL failed (requested via A -> B(supplier(sync)) -> DB_URL): DB_URL is missing',
                    });
                    expect((thrown as HaywireProviderError).cause).to.be.instanceOf(
                        MissingEnvError
                    );
                });

                test('Each failure is wrapped', async () => {
                    const container = createContainer(
                        createModule(bind(A).withDependencies([B, C]).withConstructorProvider())
                            .addBinding(
                                bind(B).withAsyncFactory(async () => {
                                    throw new Error('Bad B');
                                })
                            )
                            .addBinding(
                                bind(C).withAsyncFactory(async () => {
                                    throw new Error('Bad C');
                                })
                            )
                    );
                    const thrown = await catchThrown(async () => container.getAsync(A));
                    expect(thrown).to.contains({
                        message:
                            'Multiple errors: [Provider for B failed (requested via A -> B): Bad B, Provider for C failed (requested via A -> C): Bad C]',
                    });
                });

                test('Eager singleton during preload', async () => {
                    const container = createContainer(
                        throwingModule.replaceBinding(
                            bind(urlId)
                                .withFactory(() => {
                                    throw new MissingEnvError('DB_URL is missing');
                                })
                                .scoped(eagerSingletonScope)
                        )
                    );
                    const thrown = await catchThrown(() => {
                        container.preload();
                    });
                    expect(thrown).to.contains({
                        message: 'Provider for DB_URL failed: DB_URL is missing',
                    });
                });

                test('unsafeRawProviderErrors', async () => {
                    const options = { unsafeRawProviderErrors: true };
                    const containers = [
                        createContainer(throwingModule, options),
                        throwingModule.toContainer(options),
                        createContainer(createContainerFactory(throwingModule, options)),
                        throwingModule.toContainerFactory(options).toContainer(),
                    ];
                    for (const container of containers) {
                        expect(await catchThrown(() => container.get(A))).to.be.instanceOf(
                            MissingEnvError
                        );
                    }
                    // Values that are not errors reach a multi error as they are
                    const multiContainer = createContainer(
                        createModule(bind(A).withDependencies([B, C]).withConstructorProvider())
                            .addBinding(
                                bind(B).withAsyncFactory(async () => {
                                    throw 'Bad B';
                                })
                            )
                            .addBinding(
                                bind(C).withAsyncFactory(async () => {
                                    throw 'Bad C';
                                })
                            ),
                        options
                    );
                    expect(await catchThrown(async () => multiContainer.getAsync(A))).to.contains({
                        message: 'Multiple errors: [Bad B, Bad C]',
                    });

                    // Defaults to wrapping, also for factories
                    expect(
                        await catchThrown(() =>
                            createContainerFactory(throwingModule).toContainer().get(A)
                        )
                    ).to.be.instanceOf(HaywireProviderError);
                });
            });

            suite('Request path', () => {
                const pluginId = identifier<string>('plugin').list();

                test('List element', async () => {
                    const container = createContainer(
                        createModule(bind(A).withDependencies([pluginId]).withConstructorProvider())
                            .addBinding(bind(pluginId).withInstance('ok'))
                            .addBinding(bind(pluginId).withFactory(() => null as unknown as string))
                    );

                    const thrown = await catchThrown(() => container.get(A));
                    expect(thrown).to.be.instanceOf(HaywireNullResponseError).and.contains({
                        message:
                            'Null value returned for non-nullable provider: plugin(list) (requested via A -> plugin(list))',
                    });
                    expect((thrown as HaywireNullResponseError).requestPath).to.deep.equal([
                        identifier(A),
                        pluginId,
                    ]);
                });

                test('Direct request', async () => {
                    const container = createContainer(
                        createModule(bind(A).withFactory(() => null as unknown as A))
                    );

                    const thrown = await catchThrown(() => container.get(A));
                    expect(thrown).to.contains({
                        message: 'Null value returned for non-nullable provider: A',
                    });
                    expect((thrown as HaywireNullResponseError).requestPath).to.deep.equal([
                        identifier(A),
                    ]);
                });

                test('Eager request starts its own path', async () => {
                    const container = createContainer(
                        createModule(bind(A).withDependencies([B]).withConstructorProvider())
                            .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                            .addBinding(
                                bind(C)
                                    .withFactory(() => null as unknown as C)
                                    .scoped(eagerRequestScope)
                            )
                    );

                    // Created at the start of the request, before resolving A's dependencies reaches it
                    const thrown = await catchThrown(() => container.get(A));
                    expect((thrown as HaywireNullResponseError).requestPath).to.deep.equal([
                        identifier(C),
                    ]);
                });
            });
        });
    });

    suite('Scope caching', () => {
        test('Async errors are temporarily cached', async () => {
            const aSupplier = identifier<{
                supply: AsyncSupplier<A>;
            }>();

            const container = createContainer(
                createModule(
                    bind(aSupplier)
                        .withDependencies([
                            identifier(A).supplier({
                                sync: false,
                                propagateScope: true,
                            }),
                        ])
                        .withProvider(supply => ({ supply }))
                )
                    .addBinding(
                        bind(A)
                            .withDependencies([B, C])
                            .withConstructorProvider()
                            .scoped(requestScope)
                    )
                    .addBinding(
                        bind(B)
                            .withFactory(() => 123 as unknown as B)
                            .scoped(singletonScope)
                    )
                    .addBinding(
                        bind(C)
                            .withAsyncFactory(async () => {
                                await setTimeout(5);
                                throw new Error('Bad C');
                            })
                            .scoped(singletonScope)
                    )
            );

            const { supply } = await container.getAsync(aSupplier);

            const settled = await Promise.allSettled([
                supply(),
                supply(),
                container.getAsync(B),
                container.getAsync(C),
            ]);

            expect(settled.every(settle => settle.status === 'rejected')).to.equal(true);
            const errors = (settled as PromiseRejectedResult[]).map(
                ({ reason }) => reason as Error
            );

            // First two errors are the exact same, because A was temporarily cached
            expect(errors[0]).to.be.an.instanceOf(HaywireMultiError);
            expect(errors[0]).to.eq(errors[1]);

            const { causes } = errors[0] as HaywireMultiError;

            // Causes are related to B + C failures
            expect(causes[0]).to.be.an.instanceOf(HaywireInstanceOfResponseError).that.contains({
                message:
                    'Value 123 returned by provider is not instance of class: B (requested via haywire-id -> A(supplier(async, propagating)) -> B)',
            });
            expect(causes[1]).to.be.an.instanceOf(HaywireProviderError).that.contains({
                message:
                    'Provider for C failed (requested via haywire-id -> A(supplier(async, propagating)) -> C): Bad C',
            });
            expect((causes[1] as HaywireProviderError).cause).to.contain({ message: 'Bad C' });

            // Invoking B + C result in same looking errors
            expect(errors[2]).to.be.an.instanceOf(HaywireInstanceOfResponseError).that.contains({
                message: 'Value 123 returned by provider is not instance of class: B',
            });
            // The singleton C was already being created for the supplier's request, so this request
            // shares its failure, including the path of the request that started creating it
            expect(errors[3]).to.equal(causes[1]);

            // B is not cached because it is sync
            expect(causes[0]).to.not.equal(errors[2]);
            // C is cached because it is async
            expect(causes[1]).to.equal(errors[3]);

            const secondSettled = await Promise.allSettled([supply(), container.getAsync(C)]);

            expect(secondSettled.every(settle => settle.status === 'rejected')).to.equal(true);
            const secondErrors = (secondSettled as PromiseRejectedResult[]).map(
                ({ reason }) => reason as Error
            );

            // A+C's failures were removed from cache
            expect(secondErrors[0]).to.not.equal(errors[0]);
            expect(secondErrors[1]).to.not.equal(errors[1]);
        });

        test('A failure shared by several dependents is reported once', async () => {
            const container = createContainer(
                createModule(
                    bind(A).withDependencies([B, C]).withConstructorProvider().scoped(requestScope)
                )
                    .addBinding(
                        bind(B)
                            .withDependencies([D])
                            .withAsyncProvider(async d => new B(d))
                    )
                    .addBinding(
                        bind(C)
                            .withDependencies([D])
                            .withAsyncProvider(async d => new C(d))
                    )
                    .addBinding(
                        bind(D)
                            .withAsyncFactory(async () => {
                                throw new Error('<ERROR>');
                            })
                            .scoped(singletonScope)
                    )
            );

            const err = await catchThrown(async () => container.getAsync(A));
            expect(err).to.be.an.instanceOf(HaywireProviderError);
            expect((err as HaywireProviderError).cause).to.contain({ message: '<ERROR>' });
        });

        suite('A cached failure is not an unhandled rejection', () => {
            // The requests creating or waiting for a cached value report its failure, so the
            // failure must not also crash the process when no other request waits for it.
            const withUnhandled = trackUnhandledRejections();

            for (const scope of [
                singletonScope,
                eagerSingletonScope,
                requestScope,
                eagerRequestScope,
                isolatedRequestScope,
            ] as const) {
                suite(scope.description!, () => {
                    withUnhandled.test('Provider fails', async ({ unhandled }) => {
                        const container = createContainer(
                            createModule(
                                bind(A)
                                    .withAsyncFactory(async () => {
                                        throw new Error('<ERROR>');
                                    })
                                    .scoped(scope)
                            )
                        );

                        await expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>');

                        await setTimeout(0);
                        expect(unhandled).to.deep.equal([]);
                    });

                    withUnhandled.test('Dependency fails', async ({ unhandled }) => {
                        const container = createContainer(
                            createModule(
                                bind(A)
                                    .withDependencies([B])
                                    .withAsyncProvider(async b => new A(b))
                                    .scoped(scope)
                            ).addBinding(
                                bind(B).withFactory(() => {
                                    throw new Error('<ERROR>');
                                })
                            )
                        );

                        await expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>');

                        await setTimeout(0);
                        expect(unhandled).to.deep.equal([]);
                    });

                    withUnhandled.test(
                        'Concurrent requests share the failure',
                        async ({ unhandled }) => {
                            const container = createContainer(
                                createModule(
                                    bind(A)
                                        .withDependencies([B, B])
                                        .withAsyncProvider(async (...bs) => new A(...bs))
                                ).addBinding(
                                    bind(B)
                                        .withAsyncFactory(async () => {
                                            await setTimeout(1);
                                            throw new Error('<ERROR>');
                                        })
                                        .scoped(scope)
                                )
                            );

                            await Promise.all([
                                expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>'),
                                expect(container.getAsync(B)).to.be.rejectedWith('<ERROR>'),
                            ]);

                            await setTimeout(0);
                            expect(unhandled).to.deep.equal([]);
                        }
                    );
                });
            }

            withUnhandled.test(
                'A failed singleton is created again, and disposed once it succeeds',
                async ({ unhandled }) => {
                    let shouldFail = true;
                    const disposed: string[] = [];
                    const container = createContainer(
                        createModule(
                            bind(A)
                                .withDependencies([B])
                                .withAsyncProvider(async b => {
                                    if (shouldFail) {
                                        throw new Error('<ERROR>');
                                    }
                                    return Object.assign(new A(b), {
                                        [Symbol.dispose]: () => {
                                            disposed.push('A');
                                        },
                                    });
                                })
                                .scoped(singletonScope)
                        ).addBinding(
                            bind(B)
                                .withFactory(() =>
                                    Object.assign(new B(), {
                                        [Symbol.dispose]: () => {
                                            disposed.push('B');
                                        },
                                    })
                                )
                                .scoped(singletonScope)
                        )
                    );

                    await expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>');
                    shouldFail = false;
                    const a = await container.getAsync(A);
                    expect(await container.getAsync(A)).to.equal(a);

                    await container.disposeAsync();
                    expect(disposed).to.deep.equal(['A', 'B']);

                    await setTimeout(0);
                    expect(unhandled).to.deep.equal([]);
                }
            );
        });

        suite('Deferred dependency failures will evict from cache', () => {
            test('sync', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred(), identifier(C).deferred()])
                            .withConstructorProvider()
                            .scoped(singletonScope)
                    )
                        .addBinding(bind(B).withConstructorFactory().scoped(singletonScope))
                        .addBinding(
                            bind(C)
                                .withDependencies([identifier(D).deferred()])
                                .withProvider(() => new C())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([identifier(E).deferred()])
                                .withProvider(() => new D())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([identifier(F).deferred()])
                                .withProvider(() => new E())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(F)
                                .withFactory(() => Object.create(null) as F)
                                .scoped(singletonScope)
                        )
                );

                const b = container.get(B);

                const throwns = await Promise.all([
                    catchThrown(() => container.get(A)),
                    catchThrown(() => container.get(A)),
                ]);
                expect(throwns[0])
                    .to.be.an.instanceOf(HaywireInstanceOfResponseError)
                    .that.contains({
                        message:
                            'Value {} returned by provider is not instance of class: F (requested via A -> C(deferred) -> D(deferred) -> E(deferred) -> F(deferred))',
                    });
                expect(throwns[1]).to.be.an.instanceOf(HaywireInstanceOfResponseError);
                expect(throwns[0]).to.not.equal(throwns[1]);
                expect(() => container.get(A))
                    .to.throw(HaywireInstanceOfResponseError)
                    .that.does.not.equal(throwns[0]);

                expect(container.get(B)).to.equal(b);
            });

            test('sync, rejecting the deferred dependency the provider was given', async () => {
                let deferredC: Promise<C> | null = null;
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(C).deferred()])
                            .withProvider(c => {
                                deferredC = c;
                                return new A(c);
                            })
                            .scoped(singletonScope)
                    ).addBinding(bind(C).withFactory(() => Object.create(null) as C))
                );

                expect(() => container.get(A)).to.throw(HaywireInstanceOfResponseError);
                await expect(deferredC).to.be.rejectedWith(HaywireInstanceOfResponseError);
            });

            test('async', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred(), identifier(C).deferred()])
                            .withConstructorProvider()
                            .scoped(singletonScope)
                    )
                        .addBinding(
                            bind(B)
                                .withAsyncFactory(async () => new B())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([identifier(D).deferred()])
                                .withProvider(() => new C())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([identifier(E).deferred()])
                                .withProvider(() => new D())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([identifier(F).deferred()])
                                .withProvider(() => new E())
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(F)
                                .withAsyncFactory(async () => {
                                    throw new Error('<ERROR>');
                                })
                                .scoped(singletonScope)
                        )
                );

                const b = await container.getAsync(B);

                const throwns = await Promise.all([
                    catchThrown(async () => container.getAsync(A)),
                    catchThrown(async () => container.getAsync(A)),
                ]);
                expect(throwns[0]).to.contain({
                    message:
                        'Provider for F failed (requested via A -> C(deferred) -> D(deferred) -> E(deferred) -> F(deferred)): <ERROR>',
                });
                expect(throwns[0]).to.equal(throwns[1]);
                const thrown: unknown = await expect(container.getAsync(A)).to.be.rejectedWith(
                    Error
                );
                expect(thrown).to.not.equal(throwns[0]);

                expect(await container.getAsync(B)).to.equal(b);
            });
        });

        test('Propagate scope shares request', async () => {
            const supplierId = identifier<{
                supplyA: Supplier<A>;
                supplyB: AsyncSupplier<B>;
                c: C;
                d: D;
            }>();

            const container = createContainer(
                createModule(
                    bind(supplierId)
                        .withDependencies([
                            identifier(A).supplier({
                                sync: true,
                                propagateScope: true,
                            }),
                            identifier(B).supplier({
                                sync: false,
                                propagateScope: true,
                            }),
                            C,
                            D,
                        ])
                        .withProvider((supplyA, supplyB, c, d) => ({
                            supplyA,
                            supplyB,
                            c,
                            d,
                        }))
                )
                    .addBinding(
                        bind(A)
                            .withDependencies([C])
                            .withAsyncProvider(async c => new A(c))
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(B).withDependencies([D]).withConstructorProvider().scoped(requestScope)
                    )
                    .addBinding(bind(C).withConstructorFactory().scoped(requestScope))
                    .addBinding(bind(D).withConstructorFactory().scoped(eagerRequestScope))
            );

            const supplier = await container.getAsync(supplierId);

            const a = supplier.supplyA();
            expect(a).to.be.an.instanceOf(A);
            expect(a).to.equal(supplier.supplyA());
            expect(a).to.not.equal(await container.getAsync(A));

            const b = await supplier.supplyB();
            expect(b).to.equal(await supplier.supplyB());

            expect(supplier.c).to.equal(a.params[0]);
            expect(supplier.d).to.equal(b.params[0]);
        });

        test('Supplier scope opts out of request', async () => {
            const supplierId = identifier<{
                supplyA: Supplier<A>;
                supplyB: AsyncSupplier<B>;
                c: C;
                d: D;
                e: E;
                f: F;
            }>();

            const container = createContainer(
                createModule(
                    bind(supplierId)
                        .withDependencies([
                            identifier(A).supplier({
                                sync: true,
                                propagateScope: true,
                            }),
                            identifier(B).supplier({
                                sync: false,
                                propagateScope: true,
                            }),
                            C,
                            D,
                            E,
                            F,
                        ])
                        .withAsyncProvider((supplyA, supplyB, c, d, e, f) => ({
                            supplyA,
                            supplyB,
                            c,
                            d,
                            e,
                            f,
                        }))
                )
                    .addBinding(
                        bind(A)
                            .withDependencies([C, E, F])
                            .withConstructorProvider()
                            .scoped(isolatedRequestScope)
                    )
                    .addBinding(
                        bind(B)
                            .withDependencies([D, E, F])
                            .withConstructorProvider()
                            .scoped(isolatedRequestScope)
                    )
                    .addBinding(
                        bind(C)
                            .withDependencies([E])
                            .withAsyncProvider(e => new C(e))
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(D).withDependencies([E]).withConstructorProvider().scoped(requestScope)
                    )
                    .addBinding(bind(E).withDependencies([F]).withConstructorProvider())
                    .addBinding(bind(F).withConstructorFactory().scoped(isolatedRequestScope))
            );

            const supplier = await container.getAsync(supplierId);

            expect(supplier.supplyA()).to.not.equal(supplier.supplyA());
            expect(await supplier.supplyB()).to.not.equal(await supplier.supplyB());

            const aParams = supplier.supplyA().params as [C, E, F];
            expect(aParams[0]).to.equal(supplier.c);
            const b = await supplier.supplyB();
            const bParams = b.params as [D, E, F];
            expect(bParams[0]).to.equal(supplier.d);

            expect(aParams[1].params[0]).to.equal(aParams[2]);
            expect(bParams[1].params[0]).to.equal(bParams[2]);

            expect(supplier.f).to.not.equal(aParams[2]);
            expect(supplier.f).to.not.equal(bParams[2]);
        });

        suite('Eager singletons are available immediately', () => {
            test('Async component', async () => {
                const supplierId = identifier<{
                    aSupplier: Supplier<A>;
                    bSupplier: Supplier<B>;
                    cSupplier: Supplier<C>;
                }>();

                const container = createContainer(
                    createModule(
                        bind(supplierId)
                            .withDependencies([
                                identifier(A).supplier(),
                                identifier(B).supplier(),
                                identifier(C).supplier(),
                            ])
                            .withAsyncProvider((aSupplier, bSupplier, cSupplier) => ({
                                aSupplier,
                                bSupplier,
                                cSupplier,
                            }))
                    )
                        .addBinding(
                            bind(A)
                                .withDependencies([
                                    identifier(B).supplier(),
                                    identifier(C).supplier('async'),
                                ])
                                .withAsyncProvider(
                                    async (bSupplier, cSupplier) =>
                                        new A(bSupplier(), await cSupplier())
                                )
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(B)
                                .withDependencies([
                                    identifier(C).supplier(),
                                    identifier(B).deferred(),
                                ])
                                .withAsyncProvider((cSupplier, lateB) => new B(cSupplier(), lateB))
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(C)
                                .withAsyncFactory(() => new C())
                                .scoped(eagerSingletonScope)
                        )
                );

                const supplier = await container.getAsync(supplierId);
                expect(await container.getAsync(supplierId)).to.not.equal(supplier);

                expect(supplier.aSupplier()).to.equal(await container.getAsync(A));
                expect(supplier.bSupplier()).to.equal(await container.getAsync(B));
                expect(supplier.cSupplier()).to.equal(await container.getAsync(C));

                expect(supplier.aSupplier().params[0]).to.equal(supplier.bSupplier());
                expect(supplier.aSupplier().params[1]).to.equal(supplier.cSupplier());
                expect(supplier.bSupplier().params[0]).to.equal(supplier.cSupplier());
                expect(await supplier.bSupplier().params[1]).to.equal(await container.getAsync(B));
            });

            test('Sync component', async () => {
                const supplierId = identifier<{
                    aSupplier: AsyncSupplier<A>;
                    bSupplier: AsyncSupplier<B>;
                    cSupplier: AsyncSupplier<C>;
                }>();

                const container = createContainer(
                    createModule(
                        bind(supplierId)
                            .withDependencies([
                                identifier(A).supplier('async'),
                                identifier(B).supplier('async'),
                                identifier(C).supplier('async'),
                            ])
                            .withProvider((aSupplier, bSupplier, cSupplier) => ({
                                aSupplier,
                                bSupplier,
                                cSupplier,
                            }))
                    )
                        .addBinding(
                            bind(A)
                                .withDependencies([
                                    identifier(B).supplier(),
                                    identifier(C).supplier(),
                                ])
                                .withProvider((bSupplier, cSupplier) => {
                                    const b = bSupplier();
                                    const c = cSupplier();
                                    expect(b).to.be.an.instanceOf(B);
                                    expect(b).to.equal(bSupplier());
                                    expect(c).to.be.an.instanceOf(C);
                                    expect(c).to.equal(cSupplier());
                                    return new A(b, c);
                                })
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(B)
                                .withDependencies([identifier(C).supplier()])
                                .withProvider(cSupplier => {
                                    const c = cSupplier();
                                    expect(c).to.be.an.instanceOf(C);
                                    expect(c).to.equal(cSupplier());
                                    return new B(c);
                                })
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(C)
                                .withFactory(() => new C())
                                .scoped(eagerSingletonScope)
                        )
                );

                const supplier = container.get(supplierId);
                expect(container.get(supplierId)).to.not.equal(supplier);

                expect(await supplier.aSupplier()).to.equal(container.get(A));
                expect(await supplier.bSupplier()).to.equal(container.get(B));
                expect(await supplier.cSupplier()).to.equal(container.get(C));

                const suppliedA1 = await supplier.aSupplier();
                expect(suppliedA1.params[0]).to.equal(await supplier.bSupplier());
                const suppliedA2 = await supplier.aSupplier();
                expect(suppliedA2.params[1]).to.equal(await supplier.cSupplier());
                const suppliedB = await supplier.bSupplier();
                expect(suppliedB.params[0]).to.equal(await supplier.cSupplier());
            });
        });

        test('Request singletons are available immediately', async () => {
            const supplierId = identifier<{
                aSupplier: Supplier<A>;
                bSupplier: Supplier<B>;
                cSupplier: Supplier<C>;
            }>();

            const container = createContainer(
                createModule(
                    bind(supplierId)
                        .withDependencies([
                            identifier(A).supplier({
                                sync: true,
                                propagateScope: true,
                            }),
                            identifier(B).supplier({
                                sync: true,
                                propagateScope: true,
                            }),
                            identifier(C).supplier({
                                sync: true,
                                propagateScope: true,
                            }),
                        ])
                        .withAsyncProvider((aSupplier, bSupplier, cSupplier) => ({
                            aSupplier,
                            bSupplier,
                            cSupplier,
                        }))
                )
                    .addBinding(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                                identifier(C).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                            ])
                            .withAsyncProvider(
                                (bSupplier, cSupplier) => new A(bSupplier(), cSupplier())
                            )
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(B)
                            .withDependencies([
                                identifier(C).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                            ])
                            .withAsyncProvider(cSupplier => new B(cSupplier()))
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(C)
                            .withAsyncFactory(() => new C())
                            .scoped(eagerRequestScope)
                    )
            );

            const supplier = await container.getAsync(supplierId);
            expect(await container.getAsync(supplierId)).to.not.equal(supplier);

            expect(supplier.aSupplier()).to.be.an.instanceOf(A);
            expect(supplier.bSupplier()).to.be.an.instanceOf(B);
            expect(supplier.cSupplier()).to.be.an.instanceOf(C);

            expect(supplier.aSupplier()).to.equal(supplier.aSupplier());
            expect(supplier.bSupplier()).to.equal(supplier.bSupplier());
            expect(supplier.cSupplier()).to.equal(supplier.cSupplier());

            expect(supplier.aSupplier().params[0]).to.equal(supplier.bSupplier());
            expect(supplier.aSupplier().params[1]).to.equal(supplier.cSupplier());
            expect(supplier.bSupplier().params[0]).to.equal(supplier.cSupplier());
        });

        test('Request singletons are available before async supplier', async () => {
            const dSupplierIdentifier = identifier<{
                dSupplier: AsyncSupplier<D>;
            }>();

            const container = createContainer(
                createModule(
                    bind(A)
                        .withDependencies([
                            identifier(B).supplier({
                                sync: false,
                                propagateScope: true,
                            }),
                            identifier(D).supplier({
                                sync: false,
                                propagateScope: true,
                            }),
                        ])
                        .withConstructorProvider()
                        .scoped(isolatedRequestScope)
                )
                    .addBinding(
                        bind(B)
                            .withDependencies([
                                identifier(C).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                            ])
                            .withConstructorProvider()
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(C)
                            .withFactory(() => {
                                throw new Error('<ERROR>');
                            })
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(D)
                            .withDependencies([
                                identifier(E).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                            ])
                            .withConstructorProvider()
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(E)
                            .withAsyncFactory(async () => new E())
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(
                        bind(dSupplierIdentifier)
                            .withDependencies([identifier(D).supplier('async')])
                            .withProvider(dSupplier => ({ dSupplier }))
                    )
            );

            const thrown: unknown = await expect(container.getAsync(A)).to.be.rejectedWith(
                HaywireProviderError
            );
            // Eager request bindings start their own request path
            expect(thrown).to.include({
                message: 'Provider for C failed: <ERROR>',
            });

            const { dSupplier } = await container.getAsync(dSupplierIdentifier);
            const d = await dSupplier();
            const eSupplier = d.params[0] as Supplier<E>;

            expect(eSupplier()).to.be.an.instanceOf(E);
            expect(eSupplier()).to.equal(eSupplier());
        });

        suite('Supplier scope opts out of request context', () => {
            test('Sync component', async () => {
                const supplierIdentifier = identifier<{
                    aSupplier: Supplier<A>;
                    aSupplierAsync: AsyncSupplier<A>;
                }>();

                const container = createContainer(
                    createModule(
                        bind(supplierIdentifier)
                            .withDependencies([
                                identifier(A).supplier({
                                    sync: true,
                                    propagateScope: true,
                                }),
                                identifier(A).supplier({
                                    sync: false,
                                    propagateScope: true,
                                }),
                            ])
                            .withProvider((aSupplier, aSupplierAsync) => ({
                                aSupplier,
                                aSupplierAsync,
                            }))
                    )
                        .addBinding(
                            bind(A)
                                .withDependencies([B, C, D])
                                .withProvider((...params) => new A(...params))
                        )
                        .addBinding(
                            bind(B)
                                .withDependencies([C, D])
                                .withProvider((...params) => new B(...params))
                        )
                        .addBinding(
                            bind(C)
                                .withFactory(() => new C())
                                .scoped(isolatedRequestScope)
                        )
                        .addBinding(
                            bind(D)
                                .withFactory(() => new D())
                                .scoped(requestScope)
                        )
                );

                const { aSupplier, aSupplierAsync } = await container.getAsync(supplierIdentifier);

                for (const supplier of [aSupplier, aSupplierAsync]) {
                    const a1 = await supplier();
                    const b = a1.params[0] as B;
                    expect(await supplier()).to.not.equal(a1);
                    const a2 = await supplier();
                    expect(a2.params[0]).to.not.equal(b);

                    // C is cached across supplier call
                    expect(a1.params[1]).to.equal(b.params[0]);
                    // But not across different requests
                    const a3 = await supplier();
                    expect(a3.params[1]).to.not.equal(a1.params[1]);

                    // D is cached across all calls
                    expect(a1.params[2]).to.equal(b.params[1]);
                    const a4 = await supplier();
                    expect(a4.params[2]).to.equal(a1.params[2]);
                }
            });

            test('Async component', async () => {
                const supplierIdentifier = identifier<{
                    aSupplierAsync: AsyncSupplier<A>;
                }>();

                const container = createContainer(
                    createModule(
                        bind(supplierIdentifier)
                            .withDependencies([
                                identifier(A).supplier({
                                    sync: false,
                                    propagateScope: true,
                                }),
                            ])
                            .withAsyncProvider(aSupplierAsync => ({
                                aSupplierAsync,
                            }))
                    )
                        .addBinding(
                            bind(A)
                                .withDependencies([B, C, D])
                                .withAsyncProvider((...params) => new A(...params))
                        )
                        .addBinding(
                            bind(B)
                                .withDependencies([C, D])
                                .withAsyncProvider((...params) => new B(...params))
                        )
                        .addBinding(
                            bind(C)
                                .withAsyncFactory(() => new C())
                                .scoped(isolatedRequestScope)
                        )
                        .addBinding(
                            bind(D)
                                .withAsyncFactory(() => new D())
                                .scoped(requestScope)
                        )
                );

                const { aSupplierAsync } = await container.getAsync(supplierIdentifier);

                const a = await aSupplierAsync();
                const b = a.params[0] as B;
                expect(await aSupplierAsync()).to.not.equal(a);
                const supplied1 = await aSupplierAsync();
                expect(supplied1.params[0]).to.not.equal(b);

                // C is cached across supplier call
                expect(a.params[1]).to.equal(b.params[0]);
                // But not across different requests
                const supplied2 = await aSupplierAsync();
                expect(supplied2.params[1]).to.not.equal(a.params[1]);

                // D is cached across all calls
                expect(a.params[2]).to.equal(b.params[1]);
                const supplied3 = await aSupplierAsync();
                expect(supplied3.params[2]).to.equal(a.params[2]);
            });
        });

        suite('Supplier scope propagates supplier request', () => {
            suite('Sync component', () => {
                const aSupplierIdentifier = identifier<{
                    aSupplier: Supplier<A>;
                }>();

                const cSupplierIdentifier = identifier<{
                    cSupplier: Supplier<C>;
                }>();

                const withContainer = beforeEach(() => {
                    const container = createContainer(
                        createModule(
                            bind(aSupplierIdentifier)
                                .withDependencies([
                                    identifier(A).supplier({
                                        sync: true,
                                        propagateScope: true,
                                    }),
                                ])
                                .withProvider(aSupplier => ({ aSupplier }))
                        )
                            .addBinding(
                                bind(A)
                                    .withDependencies([
                                        B,
                                        C,
                                        cSupplierIdentifier,
                                        cSupplierIdentifier,
                                        cSupplierIdentifier.named('request'),
                                    ])
                                    .withConstructorProvider()
                            )
                            .addBinding(bind(B).withConstructorFactory().scoped(requestScope))
                            .addBinding(
                                bind(cSupplierIdentifier)
                                    .withDependencies([
                                        identifier(C).supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withProvider(cSupplier => ({ cSupplier }))
                                    .scoped(isolatedRequestScope)
                            )
                            .addBinding(
                                bind(cSupplierIdentifier.named('request'))
                                    .withDependencies([
                                        identifier(C).supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withProvider(cSupplier => ({ cSupplier }))
                                    .scoped(requestScope)
                            )
                            .addBinding(bind(C).withConstructorFactory().scoped(requestScope))
                    );

                    return { container };
                });

                withContainer.test(
                    'Through the supplier, shares the request scope',
                    ({ container }) => {
                        const { aSupplier } = container.get(aSupplierIdentifier);
                        const a = aSupplier();
                        expect(a).to.not.equal(aSupplier());

                        const [b] = aSupplier().params;
                        expect(b).to.be.an.instanceOf(B);
                        expect(b).to.equal(aSupplier().params[0]);

                        const { cSupplier: cSupplier1 } = a.params[2] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier2 } = a.params[3] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier3 } = a.params[4] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;

                        expect(cSupplier1()).to.be.an.instanceOf(C);
                        expect(cSupplier3()).to.be.an.instanceOf(C);
                        expect(a.params[1]).to.be.an.instanceOf(C);

                        expect(cSupplier1()).to.equal(cSupplier1());
                        expect(cSupplier1()).to.equal(cSupplier2());
                        expect(cSupplier1()).to.not.equal(cSupplier3());
                        expect(cSupplier1()).to.not.equal(a.params[1]);

                        expect(aSupplier().params[1]).to.equal(a.params[1]);
                    }
                );

                withContainer.test(
                    'Through the container, starts a request scope each time',
                    ({ container }) => {
                        const aSupplier = (): A => container.get(A);
                        const a = aSupplier();
                        expect(a).to.not.equal(aSupplier());

                        const [b] = aSupplier().params;
                        expect(b).to.be.an.instanceOf(B);
                        expect(b).to.not.equal(aSupplier().params[0]);

                        const { cSupplier: cSupplier1 } = a.params[2] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier2 } = a.params[3] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier3 } = a.params[4] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;

                        expect(cSupplier1()).to.be.an.instanceOf(C);
                        expect(cSupplier3()).to.be.an.instanceOf(C);
                        expect(a.params[1]).to.be.an.instanceOf(C);

                        expect(cSupplier1()).to.equal(cSupplier1());
                        expect(cSupplier1()).to.equal(cSupplier2());
                        expect(cSupplier1()).to.equal(cSupplier3());
                        expect(cSupplier1()).to.equal(a.params[1]);

                        expect(aSupplier().params[1]).to.not.equal(a.params[1]);
                    }
                );
            });

            suite('Async component', () => {
                const aSupplierIdentifier = identifier<{
                    aSupplier: AsyncSupplier<A>;
                }>();

                const cSupplierIdentifier = identifier<{
                    cSupplier: AsyncSupplier<C>;
                }>();

                const withContainer = beforeEach(() => {
                    const container = createContainer(
                        createModule(
                            bind(aSupplierIdentifier)
                                .withDependencies([
                                    identifier(A).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                ])
                                .withAsyncProvider(aSupplier => ({ aSupplier }))
                        )
                            .addBinding(
                                bind(A)
                                    .withDependencies([
                                        B,
                                        C,
                                        cSupplierIdentifier,
                                        cSupplierIdentifier,
                                        cSupplierIdentifier.named('request'),
                                    ])
                                    .withAsyncProvider((...params) => new A(...params))
                            )
                            .addBinding(
                                bind(B)
                                    .withAsyncProvider(() => new B())
                                    .withDependencies([])
                                    .scoped(requestScope)
                            )
                            .addBinding(
                                bind(cSupplierIdentifier)
                                    .withDependencies([
                                        identifier(C).supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withAsyncProvider(cSupplier => ({ cSupplier }))
                                    .scoped(isolatedRequestScope)
                            )
                            .addBinding(
                                bind(cSupplierIdentifier.named('request'))
                                    .withDependencies([
                                        identifier(C).supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withAsyncProvider(cSupplier => ({ cSupplier }))
                                    .scoped(requestScope)
                            )
                            .addBinding(
                                bind(C)
                                    .withAsyncProvider(() => new C())
                                    .withDependencies([])
                                    .scoped(requestScope)
                            )
                    );

                    return { container };
                });

                withContainer.test(
                    'Through the supplier, shares the request scope',
                    async ({ container }) => {
                        const { aSupplier } = await container.getAsync(aSupplierIdentifier);
                        const a1 = await aSupplier();
                        const a2 = await aSupplier();
                        expect(a1).to.not.equal(a2);

                        const a3 = await aSupplier();
                        const [b] = a3.params;
                        expect(b).to.be.an.instanceOf(B);

                        const a4 = await aSupplier();
                        expect(b).to.equal(a4.params[0]);

                        const { cSupplier: cSupplier1 } = a1.params[2] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier2 } = a1.params[3] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier3 } = a1.params[4] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;

                        expect(await cSupplier1()).to.be.an.instanceOf(C);
                        expect(await cSupplier3()).to.be.an.instanceOf(C);
                        expect(a1.params[1]).to.be.an.instanceOf(C);

                        expect(await cSupplier1()).to.equal(await cSupplier1());
                        expect(await cSupplier1()).to.equal(await cSupplier2());
                        expect(await cSupplier1()).to.not.equal(await cSupplier3());
                        expect(await cSupplier1()).to.not.equal(a1.params[1]);

                        const supplied = await aSupplier();
                        expect(supplied.params[1]).to.equal(a1.params[1]);
                    }
                );

                withContainer.test(
                    'Through the container, starts a request scope each time',
                    async ({ container }) => {
                        const aSupplier = async (): Promise<A> => container.getAsync(A);
                        const a1 = await aSupplier();
                        const a2 = await aSupplier();
                        expect(a1).to.not.equal(a2);

                        const a3 = await aSupplier();
                        const [b] = a3.params;
                        expect(b).to.be.an.instanceOf(B);

                        const a4 = await aSupplier();
                        expect(b).to.not.equal(a4.params[0]);

                        const { cSupplier: cSupplier1 } = a1.params[2] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier2 } = a1.params[3] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;
                        const { cSupplier: cSupplier3 } = a1.params[4] as HaywireIdType<
                            typeof cSupplierIdentifier
                        >;

                        expect(await cSupplier1()).to.be.an.instanceOf(C);
                        expect(await cSupplier3()).to.be.an.instanceOf(C);
                        expect(a1.params[1]).to.be.an.instanceOf(C);

                        expect(await cSupplier1()).to.equal(await cSupplier1());
                        expect(await cSupplier1()).to.equal(await cSupplier2());
                        expect(await cSupplier1()).to.equal(await cSupplier3());
                        expect(await cSupplier1()).to.equal(a1.params[1]);

                        const supplied = await aSupplier();
                        expect(supplied.params[1]).to.not.equal(a1.params[1]);
                    }
                );
            });
        });

        suite('Eager binding order', () => {
            test('Sync component', () => {
                const order: string[] = [];
                const addToOrder = <T extends TrackParams>(x: T): T => {
                    order.push(x.constructor.name);
                    return x;
                };

                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([B])
                            .withProvider(() => addToOrder(new A()))
                            .scoped(requestScope)
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([C])
                                .withProvider(() => addToOrder(new B()))
                                .scoped(eagerRequestScope)
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([D])
                                .withProvider(() => addToOrder(new C()))
                                .scoped(transientScope)
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([E])
                                .withProvider(() => addToOrder(new D()))
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([identifier(E).deferred()])
                                .withProvider(() => addToOrder(new E()))
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(F)
                                .withFactory(() => addToOrder(new F()))
                                .scoped(eagerSingletonScope)
                        )
                );

                container.get(A);

                expect(order).to.deep.equal([
                    // Eager singletons + direct dependencies
                    'E',
                    'D',
                    'F',
                    // Eager request + direct dependencies
                    'C',
                    'B',
                    // Requested value
                    'A',
                ]);
            });

            test('Async component', async () => {
                const order: string[] = [];
                const addToOrder = <T extends TrackParams>(x: T): T => {
                    order.push(x.constructor.name);
                    return x;
                };

                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([B])
                            .withAsyncProvider(async () => addToOrder(new A()))
                            .scoped(isolatedRequestScope)
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([C])
                                .withAsyncProvider(async () => addToOrder(new B()))
                                .scoped(eagerRequestScope)
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([D])
                                .withAsyncProvider(async () => addToOrder(new C()))
                                .scoped(transientScope)
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([E])
                                .withAsyncProvider(async () => addToOrder(new D()))
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(E)
                                .withDependencies([identifier(E).deferred()])
                                .withAsyncProvider(async () => addToOrder(new E()))
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(F)
                                .withAsyncFactory(async () => addToOrder(new F()))
                                .scoped(eagerSingletonScope)
                        )
                );

                await container.getAsync(A);

                expect(order).to.deep.equal([
                    // Eager singletons + direct dependencies
                    'F',
                    'E',
                    'D',
                    // Eager request + direct dependencies
                    'C',
                    'B',
                    // Requested value
                    'A',
                ]);
            });

            test('Eager singletons needed by a sync supplier come first', () => {
                const order: string[] = [];
                const addToOrder = <T extends TrackParams>(x: T): T => {
                    order.push(x.constructor.name);
                    return x;
                };

                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([
                                identifier(B).supplier(),
                                identifier(C).supplier('async'),
                            ])
                            .withProvider(() => addToOrder(new A()))
                            .scoped(eagerSingletonScope)
                    )
                        .addBinding(
                            bind(B)
                                .withFactory(() => addToOrder(new B()))
                                .scoped(eagerSingletonScope)
                        )
                        .addBinding(
                            bind(C)
                                .withFactory(() => addToOrder(new C()))
                                .scoped(eagerSingletonScope)
                        )
                );

                container.preload();

                // An async supplier's binding is created in its turn, not first
                expect(order).to.deep.equal(['B', 'A', 'C']);
            });

            test('A sync container preloads before preloadAsync returns', async () => {
                const order: string[] = [];
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withFactory(() => {
                                order.push('A');
                                return new A();
                            })
                            .scoped(eagerSingletonScope)
                    )
                );

                const preloaded = container.preloadAsync();
                order.push('returned');
                await preloaded;

                expect(order).to.deep.equal(['A', 'returned']);
            });

            /**
             * An eager request binding that only an eager singleton depends on, counting how often it is created.
             *
             * @returns module, and the count
             */
            const eagerRequestBehindSingleton = () => {
                const counter = { created: 0 };
                const module = createModule(
                    bind(B)
                        .withFactory(() => {
                            counter.created++;
                            return new B();
                        })
                        .scoped(eagerRequestScope)
                ).addBinding(
                    bind(C)
                        .withDependencies([B])
                        .withConstructorProvider()
                        .scoped(eagerSingletonScope)
                );
                return { counter, module };
            };

            test('Eager request values behind an eager singleton are created once (sync)', () => {
                const { counter, module } = eagerRequestBehindSingleton();
                const container = createContainer(
                    module.addBinding(bind(A).withDependencies([C]).withConstructorProvider())
                );

                container.get(A);
                container.get(A);

                expect(counter.created).to.equal(1);
            });

            test('Eager request values behind an eager singleton are created once (async)', async () => {
                const { counter, module } = eagerRequestBehindSingleton();
                const container = createContainer(
                    module.addBinding(
                        bind(A)
                            .withDependencies([C])
                            .withAsyncProvider(async (c: C) => new A(c))
                    )
                );

                await container.getAsync(A);
                await container.getAsync(A);

                expect(counter.created).to.equal(1);
            });

            test('A failing eager singleton names its request path', async () => {
                const module = createModule(
                    bind(A)
                        .withDependencies([B])
                        .withConstructorProvider()
                        .scoped(eagerSingletonScope)
                );
                const message =
                    'Null value returned for non-nullable provider: B (requested via A -> B)';

                expect(() => {
                    createContainer(
                        module.addBinding(bind(B).withFactory(() => null as unknown as B))
                    ).preload();
                }).to.throw(HaywireNullResponseError, message);
                await expect(
                    createContainer(
                        module.addBinding(
                            bind(B).withAsyncFactory(async () => null as unknown as B)
                        )
                    ).preloadAsync()
                ).to.be.rejectedWith(HaywireNullResponseError, message);
            });

            test('A failing eager request binding names its request path', async () => {
                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([B])
                            .withAsyncProvider(async (b: B) => new A(b))
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([C])
                                .withConstructorProvider()
                                .scoped(eagerRequestScope)
                        )
                        .addBinding(bind(C).withAsyncFactory(async () => null as unknown as C))
                );

                await expect(container.getAsync(A)).to.be.rejectedWith(
                    HaywireNullResponseError,
                    'Null value returned for non-nullable provider: C (requested via B -> C)'
                );
            });
        });

        test('A sync supplier and a direct dependency share the request instance', async () => {
            const container = createContainer(
                createModule(
                    bind(A)
                        .withDependencies([B, C])
                        .withAsyncProvider(async (b, c) => new A(b, c))
                )
                    .addBinding(
                        bind(B)
                            .withDependencies([
                                identifier(C).supplier({ sync: true, propagateScope: true }),
                            ])
                            .withProvider(getC => new B(getC()))
                    )
                    .addBinding(
                        // Sync once its eager value exists, and its async supplier is only a function
                        bind(C)
                            .withDependencies([D, identifier(E).supplier('async')])
                            .withConstructorProvider()
                            .scoped(requestScope)
                    )
                    .addBinding(
                        bind(D)
                            .withAsyncFactory(async () => new D())
                            .scoped(eagerRequestScope)
                    )
                    .addBinding(bind(E).withAsyncFactory(async () => new E()))
            );

            const a = await container.getAsync(A);
            const [b, c] = a.params as [B, C];
            expect(b.params[0]).to.be.an.instanceOf(C);
            expect(b.params[0]).to.equal(c);
        });

        suite('Eager values behind other bindings', () => {
            // Eager bindings may be async, and their dependents still treated as sync, because the
            // eager value is created first. That must hold however deep the eager binding is.
            const makeAsyncEager = (scope: typeof eagerRequestScope | typeof eagerSingletonScope) =>
                bind(C)
                    .withAsyncFactory(async () => new C())
                    .scoped(scope);

            for (const scope of [eagerRequestScope, eagerSingletonScope] as const) {
                suite(scope === eagerRequestScope ? 'Eager request' : 'Eager singleton', () => {
                    test('Two dependencies deep', async () => {
                        const container = createContainer(
                            createModule(makeAsyncEager(scope))
                                .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                                .addBinding(bind(A).withDependencies([B]).withConstructorProvider())
                        );

                        const a = await container.getAsync(A);
                        const b = a.params[0] as B;
                        expect(b.params[0]).to.be.an.instanceOf(C);
                    });

                    test('Behind a sync propagating supplier', async () => {
                        const container = createContainer(
                            createModule(makeAsyncEager(scope))
                                .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                                .addBinding(
                                    bind(A)
                                        .withDependencies([
                                            identifier(B).supplier({
                                                sync: true,
                                                propagateScope: true,
                                            }),
                                        ])
                                        .withConstructorProvider()
                                )
                        );
                        container.check();

                        const a = await container.getAsync(A);
                        const b = (a.params[0] as Supplier<B>)();
                        expect(b.params[0]).to.be.an.instanceOf(C);
                    });

                    test('Behind an async propagating supplier', async () => {
                        const container = createContainer(
                            createModule(makeAsyncEager(scope))
                                .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                                .addBinding(
                                    bind(A)
                                        .withDependencies([
                                            identifier(B).supplier({
                                                sync: false,
                                                propagateScope: true,
                                            }),
                                        ])
                                        .withConstructorProvider()
                                )
                        );

                        const a = await container.getAsync(A);
                        const b = await (a.params[0] as AsyncSupplier<B>)();
                        expect(b.params[0]).to.be.an.instanceOf(C);
                    });

                    test('Behind a deferred dependency', async () => {
                        const container = createContainer(
                            createModule(makeAsyncEager(scope))
                                .addBinding(bind(D).withDependencies([C]).withConstructorProvider())
                                .addBinding(bind(B).withDependencies([D]).withConstructorProvider())
                                .addBinding(
                                    bind(A)
                                        .withDependencies([identifier(B).deferred()])
                                        .withConstructorProvider()
                                )
                        );

                        const a = await container.getAsync(A);
                        const b = await (a.params[0] as Deferred<B>);
                        const d = b.params[0] as D;
                        expect(d.params[0]).to.be.an.instanceOf(C);
                    });
                });
            }

            test('Request scoped value is shared with an intermediate binding', () => {
                const container = createContainer(
                    createModule(bind(C).withConstructorFactory().scoped(eagerRequestScope))
                        .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                        .addBinding(bind(A).withDependencies([B, C]).withConstructorProvider())
                );

                const a = container.get(A);
                const b = a.params[0] as B;
                expect(b.params[0]).to.equal(a.params[1]);
                expect(container.get(A).params[1]).to.not.equal(a.params[1]);
            });

            test('Eager singleton waits for an eager singleton behind a transient binding', async () => {
                const order: string[] = [];
                const container = createContainer(
                    createModule(
                        bind(C)
                            .withAsyncFactory(async () => {
                                order.push('C');
                                return new C();
                            })
                            .scoped(eagerSingletonScope)
                    )
                        .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                        .addBinding(
                            bind(A)
                                .withDependencies([B])
                                .withProvider(b => {
                                    order.push('A');
                                    return new A(b);
                                })
                                .scoped(eagerSingletonScope)
                        )
                );

                await container.preloadAsync();
                expect(order).to.deep.equal(['C', 'A']);

                const a = await container.getAsync(A);
                const b = a.params[0] as B;
                expect(b.params[0]).to.be.an.instanceOf(C);
            });

            test('Eager singleton waits for an eager singleton its transient dependency is supplied with', async () => {
                const container = createContainer(
                    createModule(makeAsyncEager(eagerSingletonScope))
                        .addBinding(
                            bind(B)
                                .withDependencies([identifier(C).supplier()])
                                .withProvider(supplyC => new B(supplyC()))
                        )
                        .addBinding(
                            bind(A)
                                .withDependencies([B])
                                .withConstructorProvider()
                                .scoped(eagerSingletonScope)
                        )
                );

                await container.preloadAsync();

                const a = await container.getAsync(A);
                const b = a.params[0] as B;
                expect(b.params[0]).to.equal(await container.getAsync(C));
            });

            for (const scope of [eagerRequestScope, eagerSingletonScope] as const) {
                test(`Behind a later element of a list that an ${scope.description!} element reaches`, async () => {
                    const listId = identifier<B | C>().named('list').list();
                    const container = createContainer(
                        createModule(makeAsyncEager(eagerRequestScope))
                            .addBinding(
                                bind(listId)
                                    .withDependencies([B])
                                    .withProvider(b => b)
                                    .scoped(scope)
                            )
                            .addBinding(
                                bind(listId)
                                    .withDependencies([
                                        identifier(C).supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withProvider(supplyC => supplyC())
                            )
                            .addBinding(
                                bind(B)
                                    .withDependencies([listId.deferred()])
                                    .withConstructorProvider()
                            )
                            .addBinding(
                                bind(A).withDependencies([listId]).withConstructorProvider()
                            )
                    );
                    container.check();

                    const a = await container.getAsync(A);
                    const [b, c] = a.params[0] as [B, C];
                    expect(b).to.be.an.instanceOf(B);
                    expect(c).to.be.an.instanceOf(C);
                });
            }

            test('Non-propagating supplier creates eager request values in its own request', () => {
                let created = 0;
                const container = createContainer(
                    createModule(
                        bind(C)
                            .withFactory(() => {
                                ++created;
                                return new C();
                            })
                            .scoped(eagerRequestScope)
                    )
                        .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                        .addBinding(
                            bind(A)
                                .withDependencies([identifier(B).supplier()])
                                .withConstructorProvider()
                        )
                );

                const a = container.get(A);
                // The supplier starts a new request, so A's request has no use for C
                expect(created).to.equal(0);

                const supplyB = a.params[0] as Supplier<B>;
                expect(supplyB().params[0]).to.not.equal(supplyB().params[0]);
                expect(created).to.equal(2);
            });
        });
    });

    suite('Deferred dependency', () => {
        suite('supplier', () => {
            suite('Sync container', () => {
                test('Propagate request scope', async () => {
                    interface LateSupplier {
                        lateSupplier: Deferred<Supplier<LateSupplier | null | undefined>>;
                        asyncLateSupplier: Deferred<AsyncSupplier<LateSupplier | null | undefined>>;
                    }
                    const deferredProvider = (
                        supplier: Deferred<Supplier<LateSupplier | null | undefined>>,
                        asyncSupplier: Deferred<AsyncSupplier<LateSupplier | null | undefined>>
                    ): LateSupplier => ({
                        lateSupplier: supplier,
                        asyncLateSupplier: asyncSupplier,
                    });

                    const lateSupplierIdentifier = identifier<LateSupplier>();

                    const container = createContainer(
                        createModule(
                            bind(lateSupplierIdentifier.deferred().supplier())
                                .withDependencies([
                                    lateSupplierIdentifier
                                        .named('A')
                                        .nullable()
                                        .undefinable()
                                        .deferred()
                                        .supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                    lateSupplierIdentifier
                                        .named('B')
                                        .nullable()
                                        .undefinable()
                                        .deferred()
                                        .supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                ])
                                .withProvider(deferredProvider)
                                .scoped(requestScope)
                        )
                            .addBinding(
                                bind(lateSupplierIdentifier.named('A').nullable().undefinable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred().supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                        lateSupplierIdentifier.deferred().supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withProvider(deferredProvider)
                            )
                            .addBinding(
                                bind(lateSupplierIdentifier.named('B').nullable().undefinable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred().supplier({
                                            sync: true,
                                            propagateScope: true,
                                        }),
                                        lateSupplierIdentifier.deferred().supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                    ])
                                    .withProvider(deferredProvider)
                            )
                    );

                    const lateSupplier = container.get(lateSupplierIdentifier);

                    const syncLateSupplier = (await lateSupplier.lateSupplier)()!;
                    const asyncLateSupplier = (await (await lateSupplier.asyncLateSupplier)())!;

                    expect(lateSupplier).to.not.equal(syncLateSupplier);
                    expect(lateSupplier).to.not.equal(asyncLateSupplier);
                    expect(lateSupplier).to.not.equal(container.get(lateSupplierIdentifier));
                    expect(syncLateSupplier).to.not.equal(asyncLateSupplier);
                    expect(syncLateSupplier).to.not.equal((await lateSupplier.lateSupplier)());
                    expect(asyncLateSupplier).to.not.equal(
                        await (await lateSupplier.asyncLateSupplier)()
                    );

                    expect((await syncLateSupplier.lateSupplier)()).to.equal(lateSupplier);
                    expect(await (await syncLateSupplier.asyncLateSupplier)()).to.equal(
                        lateSupplier
                    );

                    expect((await asyncLateSupplier.lateSupplier)()).to.equal(lateSupplier);
                    expect(await (await asyncLateSupplier.asyncLateSupplier)()).to.equal(
                        lateSupplier
                    );
                });

                test('No propagation supplier scope', async () => {
                    interface LateSupplier {
                        lateSupplier: Deferred<Supplier<A | null | undefined>>;
                        asyncLateSupplier: Deferred<AsyncSupplier<B | null | undefined>>;
                    }
                    const deferredProvider = (
                        supplier: Deferred<Supplier<A | null | undefined>>,
                        asyncSupplier: Deferred<AsyncSupplier<B | null | undefined>>
                    ): LateSupplier => ({
                        lateSupplier: supplier,
                        asyncLateSupplier: asyncSupplier,
                    });

                    const lateSupplierIdentifier = identifier<LateSupplier>();

                    const baseModule = createModule(
                        bind(lateSupplierIdentifier.deferred().supplier())
                            .withDependencies([
                                identifier(A).nullable().undefinable().deferred().supplier(),
                                identifier(B).nullable().undefinable().deferred().supplier('async'),
                            ])
                            .withProvider(deferredProvider)
                            .scoped(isolatedRequestScope)
                    );

                    const circularContainer = createContainer(
                        baseModule.mergeModule(
                            createModule(
                                bind(identifier(A).nullable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred(),
                                        lateSupplierIdentifier.deferred(),
                                    ])
                                    .withConstructorProvider()
                                    .scoped(eagerRequestScope)
                            ).addBinding(
                                bind(identifier(B).undefinable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred(),
                                        lateSupplierIdentifier.deferred(),
                                    ])
                                    .withConstructorProvider()
                                    .scoped(eagerRequestScope)
                            )
                        )
                    );
                    expect(() => {
                        circularContainer.wire();
                    }).to.throw(HaywireCircularDependencyError);

                    const container = createContainer(
                        baseModule.mergeModule(
                            createModule(
                                bind(identifier(A).nullable())
                                    .withDependencies([identifier(B).deferred().undefinable()])
                                    .withConstructorProvider()
                            ).addBinding(
                                bind(identifier(B).undefinable())
                                    .withDependencies([identifier(A).deferred().nullable()])
                                    .withConstructorProvider()
                            )
                        )
                    );

                    const lateSupplier = container.get(lateSupplierIdentifier);

                    const aSupplier = await lateSupplier.lateSupplier;
                    const bSupplier = await lateSupplier.asyncLateSupplier;

                    expect(aSupplier()).to.be.an.instanceOf(A);
                    expect(await bSupplier()).to.be.an.instanceOf(B);

                    expect(container.get(identifier(A).nullable())).to.not.equal(aSupplier());
                    expect(container.get(identifier(B).undefinable())).to.not.equal(
                        await bSupplier()
                    );

                    expect(aSupplier()).to.not.equal(aSupplier());
                    expect(await bSupplier()).to.not.equal(await bSupplier());

                    expect(await aSupplier()!.params[0]).to.be.an.instanceOf(B);
                    expect(await aSupplier()!.params[0]).to.not.equal(await bSupplier());
                    expect(await (await bSupplier())!.params[0]).to.be.an.instanceOf(A);
                    expect(await (await bSupplier())!.params[0]).to.not.equal(aSupplier());
                });
            });

            suite('Async container', () => {
                test('Propagate request scope', async () => {
                    interface LateSupplier {
                        lateSupplier?:
                            | Deferred<Supplier<LateSupplier | null | undefined>>
                            | undefined;
                        asyncLateSupplier: Deferred<AsyncSupplier<LateSupplier | null | undefined>>;
                    }
                    const deferredProvider = async (
                        asyncSupplier: Deferred<AsyncSupplier<LateSupplier | null | undefined>>,
                        supplier?: Deferred<Supplier<LateSupplier | null | undefined>>
                    ): Promise<LateSupplier> => ({
                        lateSupplier: supplier,
                        asyncLateSupplier: asyncSupplier,
                    });

                    const lateSupplierIdentifier = identifier<LateSupplier>();

                    const container = createContainer(
                        createModule(
                            bind(lateSupplierIdentifier.deferred().supplier())
                                .withDependencies([
                                    lateSupplierIdentifier
                                        .named('A')
                                        .nullable()
                                        .undefinable()
                                        .deferred()
                                        .supplier({
                                            sync: false,
                                            propagateScope: true,
                                        }),
                                ])
                                .withAsyncProvider(deferredProvider)
                                .scoped(eagerRequestScope)
                        ).addBinding(
                            bind(lateSupplierIdentifier.named('A').nullable().undefinable())
                                .withDependencies([
                                    lateSupplierIdentifier.deferred().supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                    lateSupplierIdentifier.deferred().supplier({
                                        sync: true,
                                        propagateScope: true,
                                    }),
                                ])
                                .withAsyncProvider(deferredProvider)
                        )
                    );

                    const lateSupplier = await container.getAsync(lateSupplierIdentifier);

                    const asyncLateSupplier = (await (await lateSupplier.asyncLateSupplier)())!;

                    expect(lateSupplier).to.not.equal(asyncLateSupplier);
                    expect(lateSupplier).to.not.equal(
                        await container.getAsync(lateSupplierIdentifier)
                    );
                    expect(asyncLateSupplier).to.not.equal(
                        await (await lateSupplier.asyncLateSupplier)()
                    );

                    expect((await asyncLateSupplier.lateSupplier!)()).to.equal(lateSupplier);
                    expect(await (await asyncLateSupplier.asyncLateSupplier)()).to.equal(
                        lateSupplier
                    );
                });

                test('No propagation supplier scope', async () => {
                    interface LateSupplier {
                        lateSupplier: Deferred<Supplier<A | null | undefined>>;
                        asyncLateSupplier: Deferred<AsyncSupplier<B | null | undefined>>;
                    }
                    const deferredProvider = async (
                        supplier: Deferred<Supplier<A | null | undefined>>,
                        asyncSupplier: Deferred<AsyncSupplier<B | null | undefined>>
                    ): Promise<LateSupplier> => ({
                        lateSupplier: supplier,
                        asyncLateSupplier: asyncSupplier,
                    });

                    const lateSupplierIdentifier = identifier<LateSupplier>();

                    const baseModule = createModule(
                        bind(lateSupplierIdentifier.deferred().supplier())
                            .withDependencies([
                                identifier(A).nullable().undefinable().deferred().supplier(),
                                identifier(B).nullable().undefinable().deferred().supplier('async'),
                            ])
                            .withAsyncProvider(deferredProvider)
                            .scoped(isolatedRequestScope)
                    );

                    const circularContainer = createContainer(
                        baseModule.mergeModule(
                            createModule(
                                bind(identifier(A).nullable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred(),
                                        lateSupplierIdentifier.deferred(),
                                    ])
                                    .withConstructorProvider()
                                    .scoped(eagerRequestScope)
                            ).addBinding(
                                bind(identifier(B).undefinable())
                                    .withDependencies([
                                        lateSupplierIdentifier.deferred(),
                                        lateSupplierIdentifier.deferred(),
                                    ])
                                    .withAsyncProvider(async (...params) => new B(...params))
                                    .scoped(eagerRequestScope)
                            )
                        )
                    );
                    expect(() => {
                        circularContainer.wire();
                    }).to.throw(HaywireCircularDependencyError);

                    const container = createContainer(
                        baseModule.mergeModule(
                            createModule(
                                bind(identifier(A).nullable())
                                    .withDependencies([identifier(B).deferred().undefinable()])
                                    .withConstructorProvider()
                            ).addBinding(
                                bind(identifier(B).undefinable())
                                    .withDependencies([identifier(A).deferred().nullable()])
                                    .withConstructorProvider()
                            )
                        )
                    );

                    const lateSupplier = await container.getAsync(lateSupplierIdentifier);

                    const aSupplier = await lateSupplier.lateSupplier;
                    const bSupplier = await lateSupplier.asyncLateSupplier;

                    expect(aSupplier()).to.be.an.instanceOf(A);
                    expect(await bSupplier()).to.be.an.instanceOf(B);

                    expect(await container.getAsync(identifier(A).nullable())).to.not.equal(
                        aSupplier()
                    );
                    expect(await container.getAsync(identifier(B).undefinable())).to.not.equal(
                        await bSupplier()
                    );

                    expect(aSupplier()).to.not.equal(aSupplier());
                    expect(await bSupplier()).to.not.equal(bSupplier());

                    expect(await aSupplier()!.params[0]).to.be.an.instanceOf(B);
                    expect(await aSupplier()!.params[0]).to.not.equal(await bSupplier());
                    expect(await (await bSupplier())!.params[0]).to.be.an.instanceOf(A);
                    expect(await (await bSupplier())!.params[0]).to.not.equal(aSupplier());
                });
            });
        });

        test('Resolves circular dependencies', async () => {
            const container = createContainer(
                createModule(bind(A).withDependencies([B]).withConstructorProvider())
                    .addBinding(bind(B).withDependencies([C, D]).withConstructorProvider())
                    .addBinding(
                        bind(C)
                            .withDependencies([identifier(A).deferred().nullable()])
                            .withConstructorProvider()
                    )
                    .addBinding(
                        bind(D)
                            .withDependencies([
                                identifier(E).deferred().undefinable(),
                                identifier(F).deferred().undefinable(),
                            ])
                            .withConstructorProvider()
                    )
                    .addBinding(
                        bind(E)
                            .withDependencies([
                                identifier(E).deferred(),
                                identifier(F).deferred().undefinable(),
                                A,
                            ])
                            .withConstructorProvider()
                    )
                    .addBinding(bind(F).withDependencies([A, D, E]).withConstructorProvider())
            );

            await container.getAsync(A);
        });

        suite('A supplier of an instance already in the chain is still a supplier', () => {
            for (const [name, aSupplierId] of [
                ['Sync supplier', identifier(A).supplier()],
                ['Async supplier', identifier(A).supplier('async')],
            ] as const) {
                test(name, async () => {
                    const container = createContainer(
                        createModule(
                            bind(A)
                                .withDependencies([identifier(B).deferred()])
                                .withConstructorProvider()
                                .scoped(singletonScope)
                        ).addBinding(
                            bind(B).withDependencies([aSupplierId]).withConstructorProvider()
                        )
                    );

                    const a = await container.getAsync(A);
                    const b = (await a.params[0]) as B;
                    const aSupplier = b.params[0] as () => A | Promise<A>;
                    expect(aSupplier).to.be.a('function');
                    expect(await aSupplier()).to.equal(a);
                });
            }
        });

        suite('A deferred supplier is still a supplier', () => {
            const supplierIds = [
                identifier(A).supplier('async').deferred(),
                identifier(C).supplier('async').deferred(),
            ] as const;
            const aBinding = bind(A)
                .withDependencies([identifier(B).deferred()])
                .withConstructorProvider()
                .scoped(singletonScope);
            const cBinding = bind(C).withConstructorFactory();

            /**
             * Check the suppliers `B` was given: `A` was already created in this chain, which is no reason to pass it
             * in place of its supplier, and an async supplier returns a promise.
             *
             * @param getA - requests `A`
             */
            const expectSuppliers = async (getA: () => Promise<A>): Promise<void> => {
                const a = await getA();
                const b = (await a.params[0]) as B;
                const aSupplier = (await b.params[0]) as () => Promise<A>;
                expect(aSupplier).to.be.a('function');
                expect(await aSupplier()).to.equal(a);
                const cSupplier = (await b.params[1]) as () => Promise<C>;
                const c = cSupplier();
                expect(c).to.be.an.instanceOf(Promise);
                expect(await c).to.be.an.instanceOf(C);
            };

            test('Sync container', async () => {
                const container = createContainer(
                    createModule(aBinding)
                        .addBinding(bind(B).withDependencies(supplierIds).withConstructorProvider())
                        .addBinding(cBinding)
                );

                await expectSuppliers(async () => container.getAsync(A));
            });

            test('Async container', async () => {
                const container = createContainer(
                    createModule(aBinding)
                        .addBinding(
                            bind(B)
                                .withDependencies(supplierIds)
                                .withAsyncProvider(async (a, c) => new B(a, c))
                        )
                        .addBinding(cBinding)
                );

                await expectSuppliers(async () => container.getAsync(A));
            });
        });

        suite('A deferred propagating supplier keeps the supplier scope of its binding', () => {
            const aSupplierId = identifier<{ aSupplier: () => A | Promise<A> }>();
            const cSupplierId = identifier<{ cSupplier: Promise<Supplier<C>> }>();
            const sharedModule = createModule(
                bind(cSupplierId)
                    .withDependencies([
                        identifier(C).supplier({ sync: true, propagateScope: true }).deferred(),
                    ])
                    .withProvider(cSupplier => ({ cSupplier }))
                    .scoped(isolatedRequestScope)
            )
                .addBinding(bind(C).withConstructorFactory().scoped(requestScope))
                .addBinding(bind(D).withAsyncFactory(async () => new D()));

            /**
             * Check the `C` supplied through `A`'s isolated binding: shared within its supplier scope, and not the
             * `C` of the request `A` was created in.
             *
             * @param getASupplier - requests the propagating supplier of `A`
             */
            const expectSupplierScope = async (
                getASupplier: () => Promise<HaywireIdType<typeof aSupplierId>>
            ): Promise<void> => {
                const { aSupplier } = await getASupplier();
                const a = await aSupplier();
                const { cSupplier } = a.params[1] as HaywireIdType<typeof cSupplierId>;
                const getC = await cSupplier;
                expect(getC()).to.equal(getC());
                expect(getC()).to.not.equal(a.params[0]);
            };

            test('Sync component', async () => {
                const container = createContainer(
                    sharedModule
                        .addBinding(
                            bind(aSupplierId)
                                .withDependencies([
                                    identifier(A).supplier({ sync: true, propagateScope: true }),
                                ])
                                .withProvider(aSupplier => ({ aSupplier }))
                        )
                        .addBinding(
                            bind(A).withDependencies([C, cSupplierId]).withConstructorProvider()
                        )
                );

                await expectSupplierScope(async () => container.getAsync(aSupplierId));
            });

            test('Async component', async () => {
                const container = createContainer(
                    sharedModule
                        .addBinding(
                            bind(aSupplierId)
                                .withDependencies([
                                    identifier(A).supplier({ sync: false, propagateScope: true }),
                                ])
                                .withProvider(aSupplier => ({ aSupplier }))
                        )
                        .addBinding(
                            bind(A)
                                .withDependencies([C, cSupplierId, D])
                                .withAsyncProvider(
                                    async (c, cSupplier, d) => new A(c, cSupplier, d)
                                )
                        )
                );

                await expectSupplierScope(async () => container.getAsync(aSupplierId));
            });
        });

        test('An eager request binding can be the deferred dependency of its own dependency', async () => {
            const container = createContainer(
                createModule(
                    bind(A)
                        .withDependencies([identifier(B).deferred()])
                        .withConstructorProvider()
                        .scoped(eagerRequestScope)
                ).addBinding(
                    bind(B)
                        .withDependencies([A])
                        .withAsyncProvider(async (a: A) => new B(a))
                )
            );

            const a = await container.getAsync(A);
            const b = (await a.params[0]) as B;
            expect(b.params[0]).to.equal(a);
        });

        suite('Dependency failures propagate to top request', () => {
            test('Sync container', async () => {
                const supplierIdentifier = identifier<{
                    aSupplier: Supplier<A>;
                    dSupplier: AsyncSupplier<D>;
                }>();

                class CustomError extends Error {
                    public constructor() {
                        super('<ERROR>');
                        this.name = 'CustomError';
                    }
                }

                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred()])
                            .withConstructorProvider()
                            .scoped(requestScope)
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([identifier(C).deferred()])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([identifier(D).deferred()])
                                .withConstructorProvider()
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([identifier(A).deferred(), E])
                                .withConstructorProvider()
                                .scoped(requestScope)
                        )
                        .addBinding(
                            bind(E).withFactory(() => {
                                throw new CustomError();
                            })
                        )
                        .addBinding(
                            bind(supplierIdentifier)
                                .withDependencies([
                                    identifier(A).supplier({
                                        sync: true,
                                        propagateScope: true,
                                    }),
                                    identifier(D).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                ])
                                .withProvider((aSupplier, dSupplier) => ({
                                    aSupplier,
                                    dSupplier,
                                }))
                                .scoped(singletonScope)
                        ),
                    // Checks the provider's own error reaches every request
                    { unsafeRawProviderErrors: true }
                );

                const rejectionExpectations: PromiseLike<unknown>[] = [];
                // Perform twice, to guarantee no successful caching
                for (let i = 0; i < 2; ++i) {
                    expect(() => container.get(A)).to.throw(CustomError);
                    expect(() => container.get(D)).to.throw(CustomError);

                    const { aSupplier, dSupplier } = container.get(supplierIdentifier);
                    for (let j = 0; j < 2; ++j) {
                        expect(() => aSupplier()).to.throw(CustomError);
                        rejectionExpectations.push(
                            expect(dSupplier()).to.be.rejectedWith(CustomError)
                        );
                    }
                }
                await Promise.all(rejectionExpectations);
            });

            test('Async container', async () => {
                const supplierIdentifier = identifier<{
                    aSupplier: AsyncSupplier<A>;
                    dSupplier: AsyncSupplier<D>;
                }>();

                class CustomError extends Error {
                    public constructor() {
                        super('<ERROR>');
                        this.name = 'CustomError';
                    }
                }

                const container = createContainer(
                    createModule(
                        bind(A)
                            .withDependencies([identifier(B).deferred()])
                            .withAsyncProvider(() => new A())
                            .scoped(requestScope)
                    )
                        .addBinding(
                            bind(B)
                                .withDependencies([identifier(C).deferred()])
                                .withAsyncProvider(() => new B())
                        )
                        .addBinding(
                            bind(C)
                                .withDependencies([identifier(D).deferred()])
                                .withAsyncProvider(() => new C())
                        )
                        .addBinding(
                            bind(D)
                                .withDependencies([identifier(A).deferred(), E])
                                .withAsyncProvider(() => new D())
                                .scoped(requestScope)
                        )
                        .addBinding(
                            bind(E).withFactory(() => {
                                throw new CustomError();
                            })
                        )
                        .addBinding(
                            bind(supplierIdentifier)
                                .withDependencies([
                                    identifier(A).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                    identifier(D).supplier({
                                        sync: false,
                                        propagateScope: true,
                                    }),
                                ])
                                .withAsyncProvider((aSupplier, dSupplier) => ({
                                    aSupplier,
                                    dSupplier,
                                }))
                                .scoped(singletonScope)
                        ),
                    // Checks the provider's own error reaches every request
                    { unsafeRawProviderErrors: true }
                );

                const rejectionExpectations: PromiseLike<unknown>[] = [];
                // Perform twice, to guarantee no successful caching
                for (let i = 0; i < 2; ++i) {
                    const { aSupplier, dSupplier } = await container.getAsync(supplierIdentifier);

                    await expect(container.getAsync(A)).to.be.rejectedWith(CustomError);
                    rejectionExpectations.push(
                        expect(container.getAsync(D)).to.be.rejectedWith(CustomError)
                    );

                    for (let j = 0; j < 2; ++j) {
                        // One at a time, as a supplier doesn't wait for what another request is creating
                        await expect(aSupplier()).to.be.rejectedWith(CustomError);
                        await expect(dSupplier()).to.be.rejectedWith(CustomError);
                    }
                    await Promise.all(rejectionExpectations);
                }
            });

            suite('Failed deferred dependency is not an unhandled rejection', () => {
                // The failure is reported by the request, so a provider that only stores the
                // deferred promise (or chains `.then()`) must not crash the process.
                const withUnhandled = trackUnhandledRejections();

                withUnhandled.test('Sync provider', async ({ unhandled }) => {
                    const container = createContainer(
                        createModule(
                            bind(A)
                                .withDependencies([identifier(B).deferred()])
                                .withConstructorProvider()
                        )
                            .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                            .addBinding(
                                bind(C).withFactory(() => {
                                    throw new Error('<ERROR>');
                                })
                            )
                    );

                    expect(() => container.get(A)).to.throw('<ERROR>');
                    await expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>');

                    // Unhandled rejections are reported after the microtask queue drains
                    await setTimeout(0);
                    expect(unhandled).to.deep.equal([]);
                });

                withUnhandled.test('Async provider', async ({ unhandled }) => {
                    const container = createContainer(
                        createModule(
                            bind(A)
                                .withDependencies([identifier(B).deferred()])
                                .withAsyncProvider(async b => new A(b))
                        )
                            .addBinding(bind(B).withDependencies([C]).withConstructorProvider())
                            .addBinding(
                                bind(C).withFactory(() => {
                                    throw new Error('<ERROR>');
                                })
                            )
                    );

                    await expect(container.getAsync(A)).to.be.rejectedWith('<ERROR>');

                    // Unhandled rejections are reported after the microtask queue drains
                    await setTimeout(0);
                    expect(unhandled).to.deep.equal([]);
                });
            });
        });
    });

    suite('Deterministic behavior', () => {
        test('Self referential dependency', async () => {
            const container = createContainer(
                createModule(
                    bind(LinkedList)
                        .withDependencies([identifier(LinkedList).deferred()])
                        .withAsyncProvider(async late => {
                            const linkedList = new LinkedList(null);
                            void late.then(val => {
                                linkedList.next = val;
                            });
                            return linkedList;
                        })
                )
            );

            const node = await container.getAsync(LinkedList);

            expect(node).to.equal(node.next);
            expect(await container.getAsync(LinkedList)).to.not.equal(node);
        });

        test('Return promise from sync provider', async () => {
            interface SpecialPromise extends Promise<123> {
                specialValue: true;
                a: Deferred<A>;
                b: Deferred<B>;
            }

            const promiseIdentifier = identifier<SpecialPromise>().named('promise');
            const promiseSupplierIdentifier = identifier<{
                prom: SpecialPromise;
                promSupplier: Supplier<SpecialPromise>;
                promAsyncSupplier: AsyncSupplier<SpecialPromise>;
                lateProm: Deferred<SpecialPromise>;
            }>();

            const container = createContainer(
                createModule(
                    bind(promiseIdentifier)
                        .withDependencies([identifier(A).deferred(), identifier(B).deferred()])
                        .withProvider(
                            // eslint-disable-next-line @typescript-eslint/promise-function-async -- A provider that returns a promise without being async, the case under test
                            (lateA, lateB) => {
                                const prom = Promise.resolve(123 as const);
                                return Object.assign(prom, {
                                    specialValue: true as const,
                                    a: lateA,
                                    b: lateB,
                                });
                            }
                        )
                )
                    .mergeModule(
                        createModule(
                            bind(A)
                                .withDependencies([promiseIdentifier])
                                .withAsyncProvider(pId => new A(pId))
                                .scoped(eagerSingletonScope)
                        ).addBinding(
                            bind(B).withDependencies([promiseIdentifier]).withConstructorProvider()
                        )
                    )
                    .addBinding(
                        bind(promiseSupplierIdentifier)
                            .withDependencies([
                                promiseIdentifier,
                                promiseIdentifier.supplier(),
                                promiseIdentifier.supplier('async'),
                                promiseIdentifier.deferred(),
                            ])
                            .withAsyncProvider(
                                (prom, promSupplier, promAsyncSupplier, lateProm) => ({
                                    prom,
                                    promSupplier,
                                    promAsyncSupplier,
                                    lateProm,
                                })
                            )
                    )
            );

            const promiseSupplier = await container.getAsync(promiseSupplierIdentifier);
            expect(promiseSupplier.prom).to.be.an.instanceOf(Promise);
            expect(promiseSupplier.prom.specialValue).to.equal(true);

            expect(promiseSupplier.promSupplier()).to.contain({
                specialValue: true,
            });
            expect(await promiseSupplier.promAsyncSupplier()).to.equal(123);
            expect(await promiseSupplier.lateProm).to.equal(123);

            const a = await promiseSupplier.prom.a;
            expect(a.params[0]).to.contain({
                specialValue: true,
            });

            const b = await promiseSupplier.prom.b;
            expect(b.params[0]).to.equal(promiseSupplier.prom);
        });
    });

    suite('addBoundInstances', () => {
        const module = createModule(
            bind(A)
                .withDependencies([B, C])
                .withProvider(() => new A())
        )
            .addBinding(
                bind(B)
                    .withDependencies([C, identifier(D).nullable()])
                    .withProvider(() => new B())
                    .scoped(eagerRequestScope)
            )
            .addBinding(
                bind(C)
                    .withDependencies([
                        identifier(D).undefinable(),
                        identifier(E).deferred(),
                        identifier(F).undefinable().nullable(),
                    ])
                    .withProvider(() => new C())
                    .scoped(eagerSingletonScope)
            )
            .addBinding(new TempBinding(identifier(D)))
            .addBinding(new TempBinding(identifier(E)))
            .addBinding(new TempBinding(identifier(F).undefinable().nullable()));

        const extraId = identifier<123>().named('A').nullable();

        for (const isSynchronous of [false, true]) {
            suite(isSynchronous ? 'sync' : 'async', () => {
                for (const action of ['unchecked', 'checked', 'wired'] as const) {
                    suite(action, () => {
                        const container = createContainer(
                            isSynchronous
                                ? module
                                : module.addBinding(
                                      bind(F)
                                          .withAsyncFactory(() => new F())
                                          .named('async')
                                  )
                        );

                        if (action === 'checked') {
                            container.check();
                        } else if (action === 'wired') {
                            container.wire();
                        }

                        test('Add valid bindings', async () => {
                            const cloned = addBoundInstances(container, [
                                new InstanceBinding(identifier(D), new D()),
                                new InstanceBinding(identifier(E), new E()),
                                new InstanceBinding(identifier(F).nullable(), new F()),
                            ]);

                            expect(cloned).to.not.equal(container);
                            expect(await cloned.getAsync(A)).to.be.an.instanceOf(A);
                            expect(await cloned.getAsync(D)).to.be.an.instanceOf(D);
                            expect(
                                await cloned.getAsync(identifier(F).nullable().undefinable())
                            ).to.be.an.instanceOf(F);

                            const cloned2 = addBoundInstances(cloned, [
                                new InstanceBinding(extraId, 123),
                            ]);
                            expect(await cloned2.getAsync(extraId)).to.equal(123);
                        });

                        test('Add extra bindings', async () => {
                            const cloned = addBoundInstances(container, [
                                new InstanceBinding(extraId, 123),
                            ]);

                            await expect(cloned.getAsync(extraId.undefinable())).to.be.rejectedWith(
                                HaywireProviderMissingError
                            );
                        });

                        test('Throw on duplicate binding', () => {
                            expect(() => {
                                addBoundInstances(container, [
                                    new InstanceBinding(identifier(A), new A()),
                                ]);
                            }).to.throw(
                                HaywireModuleValidationError,
                                'Duplicate output identifier for module: A'
                            );
                        });
                    });
                }
            });
        }
    });

    suite('addBoundInstances with list bindings', () => {
        const numId = identifier<number>().named('nums').list();
        const sumId = identifier<number>().named('sum');

        for (const { name, prepare } of [
            { name: 'unwired', prepare: <T extends { wire: () => void }>(target: T): T => target },
            {
                name: 'wired',
                prepare: <T extends { wire: () => void }>(target: T): T => {
                    target.wire();
                    return target;
                },
            },
        ]) {
            suite(name, () => {
                test('Replaces a temp list binding and appends further instances', async () => {
                    // A missing list dependency becomes a temp binding in the factory. Registering
                    // the first instance replaces that temp, and the second appends to it.
                    const baseId = identifier<number>().named('base');
                    const module = createModule(
                        bind(sumId)
                            // Depend on a second eager singleton alongside the list so the
                            // rebinding walk sees both the replaced temp and an untouched binding.
                            .withDependencies([numId, baseId])
                            .withProvider((nums, base) =>
                                nums.reduce((total, num) => total + num, base)
                            )
                            // Eager singletons drive upstream-dependent tracking, which the
                            // wired rebinding paths update when the temp binding is replaced.
                            .scoped(eagerSingletonScope)
                    ).addBinding(
                        bind(baseId)
                            .withFactory(() => 100)
                            .scoped(eagerSingletonScope)
                    );

                    const factory = prepare(createContainerFactory(module));

                    const container = factory
                        .bindInstance(numId, 1)
                        .bindInstance(numId, 2)
                        .toContainer();

                    expectTypeOf(container.getAsync(numId)).toEqualTypeOf<
                        Promise<MultiList<number>>
                    >();
                    expect(await container.getAsync(numId)).to.deep.equal([1, 2]);
                    expect(await container.getAsync(sumId)).to.equal(103);
                });

                test('Appends to an existing (non-temp) list binding', async () => {
                    const module = createModule(
                        bind(sumId)
                            .withDependencies([numId])
                            .withProvider(nums => nums.reduce((total, num) => total + num, 0))
                            .scoped(eagerSingletonScope)
                    ).addBinding(
                        bind(numId)
                            .withFactory(() => 10)
                            .scoped(eagerSingletonScope)
                    );

                    const container = prepare(createContainer(module));

                    const cloned = addBoundInstances(container, [new InstanceBinding(numId, 20)]);

                    expect(await cloned.getAsync(numId)).to.deep.equal([10, 20]);
                    expect(await cloned.getAsync(sumId)).to.equal(30);
                });

                test('Adds a brand new list binding not present in the container', async () => {
                    const freshListId = identifier<number>().named('fresh').list();
                    const module = createModule(
                        bind(sumId)
                            .withFactory(() => 0)
                            .scoped(singletonScope)
                    );

                    const container = prepare(createContainer(module));

                    const cloned = addBoundInstances(container, [
                        new InstanceBinding(freshListId, 7),
                        new InstanceBinding(freshListId, 8),
                    ]);

                    expectTypeOf(cloned.getAsync(freshListId)).toEqualTypeOf<
                        Promise<MultiList<number>>
                    >();
                    expect(await cloned.getAsync(freshListId)).to.deep.equal([7, 8]);
                });
            });
        }
    });

    suite('Instances bound to a wired factory', () => {
        // The eager singleton depends on an async eager singleton, which must be created before it,
        // as well as on the instance bound in place of a placeholder.
        const asyncEager = bind(B)
            .withAsyncFactory(async () => {
                await setTimeout(1);
                return new B();
            })
            .scoped(eagerSingletonScope);

        test('Still wait for async eager singletons', async () => {
            const factory = createContainerFactory(
                createModule(
                    bind(A)
                        .withDependencies([B, C])
                        .withConstructorProvider()
                        .scoped(eagerSingletonScope)
                ).addBinding(asyncEager)
            );
            factory.wire();

            const container = factory.bindInstance(C, new C()).toContainer();

            const a = await container.getAsync(A);
            expect(a.params[0]).to.be.an.instanceOf(B);
            expect(a.params[1]).to.be.an.instanceOf(C);
        });

        test('Still wait for async eager singletons, with a list', async () => {
            const numId = identifier<number>().named('nums').list();
            const factory = createContainerFactory(
                createModule(
                    bind(A)
                        .withDependencies([B, numId])
                        .withConstructorProvider()
                        .scoped(eagerSingletonScope)
                ).addBinding(asyncEager)
            );
            factory.wire();

            const container = factory.bindInstance(numId, 1).bindInstance(numId, 2).toContainer();

            const a = await container.getAsync(A);
            expect(a.params[0]).to.be.an.instanceOf(B);
            expect(a.params[1]).to.deep.equal([1, 2]);
        });

        // Unlike a dependency, which is awaited where it is needed, a supplier can only return what is already there
        test('Still wait for async eager singletons a sync supplier returns', async () => {
            const factory = createContainerFactory(
                createModule(
                    bind(A)
                        .withDependencies([identifier(B).supplier(), C])
                        .withProvider((supplyB, c) => new A(supplyB(), c))
                        .scoped(eagerSingletonScope)
                ).addBinding(asyncEager)
            );
            factory.wire();

            const container = factory.bindInstance(C, new C()).toContainer();

            const a = await container.getAsync(A);
            expect(a.params[0]).to.equal(await container.getAsync(B));
        });

        test('Still wait for async eager singletons a sync supplier returns, with a list', async () => {
            const numId = identifier<number>().named('nums').list();
            const factory = createContainerFactory(
                createModule(
                    bind(A)
                        .withDependencies([identifier(B).supplier(), numId])
                        .withProvider((supplyB, nums) => new A(supplyB(), nums))
                        .scoped(eagerSingletonScope)
                ).addBinding(asyncEager)
            );
            factory.wire();

            const container = factory.bindInstance(numId, 1).toContainer();

            const a = await container.getAsync(A);
            expect(a.params[0]).to.equal(await container.getAsync(B));
        });
    });

    suite('List bindings', () => {
        suite('Basic list resolution', () => {
            test('Sync container with list bindings', () => {
                const numId = identifier<number>().list();

                const module = createModule(bind(numId).withFactory(() => 1))
                    .addBinding(bind(numId).withFactory(() => 2))
                    .addBinding(bind(numId).withFactory(() => 3));

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(SyncContainer);

                const result = container.get(numId);
                expectTypeOf(result).toBeArray();
                expect(result).to.deep.equal([1, 2, 3]);
            });

            test('Async container with list bindings', async () => {
                const numId = identifier<number>().list();

                const module = createModule(bind(numId).withAsyncFactory(async () => 10))
                    .addBinding(bind(numId).withFactory(() => 20))
                    .addBinding(bind(numId).withFactory(() => 30));

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(Container);
                expect(container).to.not.be.an.instanceOf(SyncContainer);

                const result = await container.getAsync(numId);
                expectTypeOf(result).toBeArray();
                expect(result).to.deep.equal([10, 20, 30]);
            });

            test('List bindings alongside regular bindings', () => {
                const numListId = identifier<number>().named('nums').list();
                const strId = identifier<string>().named('str');

                const module = createModule(bind(numListId).withFactory(() => 1))
                    .addBinding(bind(numListId).withFactory(() => 2))
                    .addBinding(bind(strId).withInstance('hello'));

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(SyncContainer);

                expect(container.get(numListId)).to.deep.equal([1, 2]);
                expect(container.get(strId)).to.equal('hello');
            });

            test('Single list binding', () => {
                const numId = identifier<number>().list();
                const module = createModule(bind(numId).withFactory(() => 42));
                const container = createContainer(module);

                expect(container.get(numId)).to.deep.equal([42]);
            });
        });

        suite('Scopes', () => {
            test('Mixed singleton and transient scopes', () => {
                const numListId = identifier<number>().list();
                let transientCount = 0;
                let singletonCount = 0;

                const module = createModule(
                    bind(numListId)
                        .withFactory(() => {
                            singletonCount += 1;
                            return singletonCount;
                        })
                        .scoped(singletonScope)
                ).addBinding(
                    bind(numListId)
                        .withFactory(() => {
                            transientCount += 1;
                            return transientCount + 100;
                        })
                        .scoped(transientScope)
                );

                const container = createContainer(module);

                const result1 = container.get(numListId);
                expect(result1).to.deep.equal([1, 101]);

                const result2 = container.get(numListId);
                // Singleton returns cached, transient gets new value
                expect(result2).to.deep.equal([1, 102]);

                const result3 = container.get(numListId);
                expect(result3).to.deep.equal([1, 103]);
            });

            test('All singleton scopes', () => {
                const numListId = identifier<number>().list();
                let count = 0;

                const module = createModule(
                    bind(numListId)
                        .withFactory(() => {
                            count += 1;
                            return count;
                        })
                        .scoped(singletonScope)
                ).addBinding(
                    bind(numListId)
                        .withFactory(() => {
                            count += 1;
                            return count + 100;
                        })
                        .scoped(singletonScope)
                );

                const container = createContainer(module);

                const result1 = container.get(numListId);
                const result2 = container.get(numListId);

                expect(result1).to.deep.equal(result2);
            });

            test('Request scoped list bindings', () => {
                const numListId = identifier<number>().list();
                let count = 0;

                const module = createModule(
                    bind(numListId)
                        .withFactory(() => {
                            count += 1;
                            return count;
                        })
                        .scoped(requestScope)
                ).addBinding(
                    bind(numListId)
                        .withFactory(() => {
                            count += 1;
                            return count + 100;
                        })
                        .scoped(requestScope)
                );

                const container = createContainer(module);

                const result1 = container.get(numListId);
                expect(result1).to.deep.equal([1, 102]);

                // New request, new values
                const result2 = container.get(numListId);
                expect(result2).to.deep.equal([3, 104]);
            });
        });

        suite('Mix of sync and async providers', () => {
            test('Sync elements stop at the first failure, as in a sync container', async () => {
                const strListId = identifier<string>().list();

                const container = createContainer(
                    createModule(
                        bind(strListId).withFactory((): string => {
                            throw new Error('<first>');
                        })
                    )
                        .addBinding(
                            bind(strListId).withFactory((): string => {
                                throw new Error('<second>');
                            })
                        )
                        .addBinding(
                            bind(A)
                                .withAsyncProvider(async () => new A())
                                .withDependencies([])
                        )
                );

                await expect(container.getAsync(strListId)).to.be.rejectedWith(
                    HaywireProviderError,
                    'failed: <first>'
                );
            });

            test('Async list makes container async', async () => {
                const strListId = identifier<string>().list();

                const module = createModule(bind(strListId).withFactory(() => 'sync')).addBinding(
                    bind(strListId).withAsyncFactory(async () => 'async')
                );

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(Container);
                expect(container).to.not.be.an.instanceOf(SyncContainer);

                const result = await container.getAsync(strListId);
                expect(result).to.deep.equal(['sync', 'async']);
            });

            test('Async element beside an instance', async () => {
                const strListId = identifier<string>().list();

                const container = createContainer(
                    createModule(bind(strListId).withAsyncFactory(async () => 'b')).addBinding(
                        bind(strListId).withInstance('a')
                    )
                );

                expect(await container.getAsync(strListId)).to.deep.equal(['b', 'a']);
                expect(await container.getAsync(strListId)).to.deep.equal(['b', 'a']);
            });

            test('Async element beside an eager singleton', async () => {
                const strListId = identifier<string>().list();

                const container = createContainer(
                    createModule(bind(strListId).withAsyncFactory(async () => 'b')).addBinding(
                        bind(strListId)
                            .withFactory(() => 'a')
                            .scoped(eagerSingletonScope)
                    )
                );

                expect(await container.getAsync(strListId)).to.deep.equal(['b', 'a']);
            });

            test('Async element beside an instance bound to a factory', async () => {
                const strListId = identifier<string>().list();

                const container = createContainerFactory(
                    createModule(bind(strListId).withAsyncFactory(async () => 'b'))
                )
                    .bindInstance(strListId, 'a')
                    .toContainer();

                expect(await container.getAsync(strListId)).to.deep.equal(['b', 'a']);
            });

            test('Async element beside a singleton first created for a dependent', async () => {
                const strListId = identifier<string>().list();
                const dependentId = identifier<string[]>().named('dependent');

                const container = createContainer(
                    createModule(bind(strListId).withAsyncFactory(async () => 'b'))
                        .addBinding(
                            bind(strListId)
                                .withFactory(() => 'a')
                                .scoped(singletonScope)
                        )
                        .addBinding(
                            bind(dependentId)
                                .withDependencies([strListId])
                                .withProvider(list => list)
                        )
                );
                expect(await container.getAsync(dependentId)).to.deep.equal(['b', 'a']);

                expect(await container.getAsync(strListId)).to.deep.equal(['b', 'a']);
            });
        });

        suite('No provider exists', () => {
            test('Undeclared list throws sync', () => {
                const numListId = identifier<number>().list();
                const otherId = identifier<string>().named('other');

                const module = createModule(bind(otherId).withInstance('hello'));
                const container = createContainer(module);

                expect(() => {
                    // @ts-expect-error
                    container.get(numListId);
                }).to.throw(HaywireContainerValidationError, 'Providers missing for container');
            });

            test('Undeclared list throws async', async () => {
                const numListId = identifier<number>().list();
                const otherId = identifier<string>().named('other');

                const module = createModule(bind(otherId).withAsyncFactory(async () => 'hello'));
                const container = createContainer(module);

                const thrown: unknown = await expect(
                    // @ts-expect-error
                    container.getAsync(numListId)
                ).to.be.rejectedWith(HaywireContainerValidationError);
                expect(thrown)
                    .to.have.property('message')
                    .that.includes('Providers missing for container');
            });
        });

        suite('List with dependencies', () => {
            test('List bindings that have their own dependencies', () => {
                const numListId = identifier<number>().list();

                const module = createModule(bind(A).withConstructorFactory())
                    .addBinding(bind(B).withConstructorFactory())
                    .addBinding(
                        bind(numListId)
                            .withDependencies([A])
                            .withProvider(a => {
                                expect(a).to.be.an.instanceOf(A);
                                return 1;
                            })
                    )
                    .addBinding(
                        bind(numListId)
                            .withDependencies([B])
                            .withProvider(b => {
                                expect(b).to.be.an.instanceOf(B);
                                return 2;
                            })
                    );

                const container = createContainer(module);
                expect(container.get(numListId)).to.deep.equal([1, 2]);
            });

            test('Async list bindings with dependencies', async () => {
                const numListId = identifier<number>().list();

                const module = createModule(bind(A).withConstructorFactory())
                    .addBinding(
                        bind(B)
                            .withAsyncFactory(async () => new B())
                            .scoped(singletonScope)
                    )
                    .addBinding(
                        bind(numListId)
                            .withDependencies([A])
                            .withProvider(a => {
                                expect(a).to.be.an.instanceOf(A);
                                return 10;
                            })
                    )
                    .addBinding(
                        bind(numListId)
                            .withDependencies([B])
                            .withAsyncProvider(async b => {
                                expect(b).to.be.an.instanceOf(B);
                                return 20;
                            })
                    );

                const container = createContainer(module);
                const result = await container.getAsync(numListId);
                expect(result).to.deep.equal([10, 20]);
            });

            test('List binding depending on supplier of regular binding', () => {
                const numListId = identifier<number>().list();

                const module = createModule(
                    bind(A).withConstructorFactory().scoped(singletonScope)
                ).addBinding(
                    bind(numListId)
                        .withDependencies([identifier(A).supplier()])
                        .withProvider(aSupplier => {
                            const a = aSupplier();
                            expect(a).to.be.an.instanceOf(A);
                            return 42;
                        })
                );

                const container = createContainer(module);
                expect(container.get(numListId)).to.deep.equal([42]);
            });

            test('List binding depending on deferred of regular binding', async () => {
                const numListId = identifier<number>().list();

                const module = createModule(
                    bind(A).withConstructorFactory().scoped(singletonScope)
                ).addBinding(
                    bind(numListId)
                        .withDependencies([identifier(A).deferred()])
                        .withAsyncProvider(async lateA => {
                            // Deferred dependency is a promise resolved after provider returns.
                            // Store it rather than awaiting inline.
                            void lateA.then(a => {
                                expect(a).to.be.an.instanceOf(A);
                            });
                            return 99;
                        })
                );

                const container = createContainer(module);
                const result = await container.getAsync(numListId);
                expect(result).to.deep.equal([99]);
            });
        });

        suite('Eager singleton preloading with list', () => {
            test('List bindings with eager singletons', async () => {
                const numListId = identifier<number>().list();
                const order: number[] = [];

                const module = createModule(
                    bind(numListId)
                        .withAsyncFactory(async () => {
                            order.push(1);
                            return 1;
                        })
                        .scoped(eagerSingletonScope)
                ).addBinding(
                    bind(numListId)
                        .withAsyncFactory(async () => {
                            order.push(2);
                            return 2;
                        })
                        .scoped(eagerSingletonScope)
                );

                const container = createContainer(module);

                const result1 = await container.getAsync(numListId);
                expect(result1).to.deep.equal([1, 2]);

                // Should be cached
                const result2 = await container.getAsync(numListId);
                expect(result2).to.deep.equal([1, 2]);
                // Only called twice total (once each during preload)
                expect(order).to.have.lengthOf(2);
            });
        });

        suite('Idempotent lifecycle', () => {
            test('List container lifecycle methods are idempotent', async () => {
                const numListId = identifier<number>().list();

                const module = createModule(bind(numListId).withFactory(() => 1)).addBinding(
                    bind(numListId).withFactory(() => 2)
                );

                const container = createContainer(module);

                container.check();
                container.check();
                container.wire();
                container.wire();
                container.preload();
                container.preload();
                await container.preloadAsync();

                expect(container.get(numListId)).to.deep.equal([1, 2]);
            });
        });

        suite('"multi" lists', () => {
            test('Multi provider contributes several elements at once', () => {
                const numId = identifier<number>().list('multi');

                const module = createModule(bind(numId).withFactory(() => [1, 2])).addBinding(
                    bind(numId).withFactory(() => [3, 4])
                );

                const result = createContainer(module).get(numId);
                expectTypeOf(result).toBeArray();
                expect(result).to.deep.equal([1, 2, 3, 4]);
            });

            test('Multi and single contributions combine into one list', () => {
                // A 'multi' binding returns several elements; a 'list' binding returns one.
                // Both are collected under the same base id and flattened together.
                const comboId = identifier<number>().named('combo');

                const module = createModule(
                    bind(comboId.list('multi')).withFactory(() => [1, 2])
                ).addBinding(bind(comboId.list()).withFactory(() => 3));

                expect(createContainer(module).get(comboId.list())).to.deep.equal([1, 2, 3]);
            });

            test('Multi provider may contribute nothing', () => {
                const numId = identifier<number>().list('multi');

                const module = createModule(bind(numId).withFactory(() => []))
                    .addBinding(bind(numId).withFactory(() => [7]))
                    .addBinding(bind(numId).withFactory(() => []));

                expect(createContainer(module).get(numId)).to.deep.equal([7]);
            });

            test('Async multi makes the container async', async () => {
                const numId = identifier<number>().list('multi');

                const module = createModule(
                    bind(numId).withAsyncFactory(async () => [1, 2])
                ).addBinding(bind(numId).withFactory(() => [3]));

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(Container);
                expect(container).to.not.be.an.instanceOf(SyncContainer);

                expect(await container.getAsync(numId)).to.deep.equal([1, 2, 3]);
            });

            test('Multi list is cached by singleton scope', () => {
                const numId = identifier<number>().list('multi');
                let calls = 0;

                const module = createModule(
                    bind(numId)
                        .withFactory(() => {
                            calls += 1;
                            return [calls, calls * 10];
                        })
                        .scoped(singletonScope)
                );

                const container = createContainer(module);
                expect(container.get(numId)).to.deep.equal([1, 10]);
                expect(container.get(numId)).to.deep.equal([1, 10]);
                expect(calls).to.equal(1);
            });
        });

        suite('Consumed as a dependency', () => {
            test('Binding receives the collected array', () => {
                const numId = identifier<number>().named('n').list();
                const sumId = identifier<number>().named('sum');

                const module = createModule(bind(numId).withFactory(() => 1))
                    .addBinding(bind(numId).withFactory(() => 2))
                    .addBinding(bind(numId).withFactory(() => 3))
                    .addBinding(
                        bind(sumId)
                            .withDependencies([numId])
                            .withProvider(nums => {
                                expectTypeOf(nums).toBeArray();
                                return nums.reduce((total, num) => total + num, 0);
                            })
                    );

                expect(createContainer(module).get(sumId)).to.equal(6);
            });

            test('Async binding receives the collected array', async () => {
                const numId = identifier<number>().named('n').list();
                const sumId = identifier<number>().named('sum');

                const module = createModule(bind(numId).withFactory(() => 1))
                    .addBinding(bind(numId).withAsyncFactory(async () => 2))
                    .addBinding(
                        bind(sumId)
                            .withDependencies([numId])
                            .withAsyncProvider(async nums =>
                                nums.reduce((total, num) => total + num, 0)
                            )
                    );

                expect(await createContainer(module).getAsync(sumId)).to.equal(3);
            });

            test('Depends on a supplier of a list', () => {
                const itemId = identifier<TrackParams>().named('item').list();
                const outId = identifier<TrackParams[]>().named('out');

                const module = createModule(
                    bind(itemId)
                        .withFactory(() => new A())
                        .scoped(transientScope)
                )
                    .addBinding(
                        bind(itemId)
                            .withFactory(() => new B())
                            .scoped(transientScope)
                    )
                    .addBinding(
                        bind(outId)
                            .withDependencies([itemId.supplier()])
                            .withProvider(supplier => {
                                const first = supplier();
                                const second = supplier();
                                expect(first).to.have.lengthOf(2);
                                expect(first[0]).to.be.an.instanceOf(A);
                                expect(first[1]).to.be.an.instanceOf(B);
                                // Each supplier invocation is a fresh request, so transient
                                // elements (and the array itself) are newly created.
                                expect(second).to.not.equal(first);
                                expect(second[0]).to.not.equal(first[0]);
                                return first;
                            })
                    );

                expect(createContainer(module).get(outId)).to.have.lengthOf(2);
            });

            test('Depends on a deferred dependency on a list', async () => {
                const itemId = identifier<number>().named('item').list();
                const collectorId = identifier<{ items: number[] | undefined }>().named(
                    'collector'
                );

                const module = createModule(
                    bind(itemId)
                        .withFactory(() => 1)
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(itemId)
                            .withFactory(() => 2)
                            .scoped(singletonScope)
                    )
                    .addBinding(
                        bind(collectorId)
                            .withDependencies([itemId.deferred()])
                            .withAsyncProvider(async lateItems => {
                                const collector: { items: number[] | undefined } = {
                                    items: undefined,
                                };
                                // Deferred dependency resolves after the provider returns.
                                void lateItems.then(items => {
                                    collector.items = items;
                                });
                                return collector;
                            })
                    );

                const collector = await createContainer(module).getAsync(collectorId);
                await setTimeout(0);
                expect(collector.items).to.deep.equal([1, 2]);
            });

            test('Depends on a deferred dependency on a list in a sync container', async () => {
                const itemId = identifier<number>().named('sync-item').list();
                const collectorId = identifier<{ items: number[] | undefined }>().named(
                    'sync-collector'
                );

                const module = createModule(
                    bind(itemId)
                        .withFactory(() => 1)
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(itemId)
                            .withFactory(() => 2)
                            .scoped(singletonScope)
                    )
                    .addBinding(
                        bind(collectorId)
                            .withDependencies([itemId.deferred()])
                            .withProvider(lateItems => {
                                const collector: { items: number[] | undefined } = {
                                    items: undefined,
                                };
                                void lateItems.then(items => {
                                    collector.items = items;
                                });
                                return collector;
                            })
                    );

                const container = createContainer(module);
                expect(container).to.be.an.instanceOf(SyncContainer);

                const collector = container.get(collectorId);
                await setTimeout(0);
                expect(collector.items).to.deep.equal([1, 2]);
            });

            test('Sync propagating supplier reaches a list dependency', () => {
                const listId = identifier<number>().named('ss-list').list();
                const midId = identifier<number>().named('ss-mid');
                const outId = identifier<number>().named('ss-out');

                const module = createModule(
                    bind(listId)
                        .withFactory(() => 1)
                        .scoped(eagerSingletonScope)
                )
                    .addBinding(
                        bind(listId)
                            .withFactory(() => 2)
                            .scoped(eagerSingletonScope)
                    )
                    .addBinding(
                        bind(midId)
                            .withDependencies([listId])
                            .withProvider(nums => nums.reduce((total, num) => total + num, 0))
                    )
                    .addBinding(
                        bind(outId)
                            .withDependencies([
                                midId.supplier({ sync: true, propagateScope: true }),
                            ])
                            .withProvider(supplier => supplier())
                    );

                const container = createContainer(module);
                // Exercises the sync-supplier safety walk over a list dependency.
                container.check();
                expect(container.get(outId)).to.equal(3);
            });
        });

        suite('Element validation', () => {
            test('Class instances are validated per element', async () => {
                const aListId = identifier(A).list();

                const container = createContainer(
                    createModule(bind(aListId).withFactory(() => new A()))
                        .addBinding(bind(aListId).withConstructorProvider().withDependencies([]))
                        .addBinding(bind(aListId).withAsyncFactory(async () => new A()))
                );

                const result = await container.getAsync(aListId);
                expectTypeOf(result).toEqualTypeOf<MultiList<A>>();
                expect(result).to.have.lengthOf(3);
                for (const element of result) {
                    expect(element).to.be.an.instanceOf(A);
                }
            });

            test('Wrong instance element is rejected', async () => {
                const aListId = identifier(A).list();
                const invalidBinding = bind(aListId).withFactory(() => new B() as unknown as A);

                expect(() => createContainer(createModule(invalidBinding)).get(aListId))
                    .to.throw(HaywireInstanceOfResponseError)
                    .contains({
                        message: 'Value B returned by provider is not instance of class: A(list)',
                    });

                await expect(
                    createContainer(
                        createModule(invalidBinding).addBinding(
                            bind(aListId).withAsyncFactory(async () => new A())
                        )
                    ).getAsync(aListId)
                ).to.be.rejectedWith(HaywireInstanceOfResponseError);
            });

            test('Null element for non-nullable list is rejected', async () => {
                const numId = identifier<number>().named('nulls').list();
                const invalidBinding = bind(numId).withFactory(() => null as unknown as number);

                expect(() => createContainer(createModule(invalidBinding)).get(numId))
                    .to.throw(HaywireNullResponseError)
                    .contains({
                        message:
                            'Null value returned for non-nullable provider: haywire-id(named: nulls, list)',
                    });

                await expect(
                    createContainer(
                        createModule(
                            bind(numId).withAsyncFactory(async () => null as unknown as number)
                        )
                    ).getAsync(numId)
                ).to.be.rejectedWith(HaywireNullResponseError);
            });

            test('Undefined element for non-undefinable list is rejected', () => {
                const numId = identifier<number>().named('undefineds').list();

                expect(() =>
                    createContainer(
                        createModule(bind(numId).withFactory(() => undefined as unknown as number))
                    ).get(numId)
                ).to.throw(HaywireUndefinedResponseError);
            });

            test('Nullable and undefinable lists accept missing elements', () => {
                const numId = identifier<number>().named('missing').list();

                const container = createContainer(
                    createModule(bind(numId.nullable()).withFactory(() => null))
                        .addBinding(bind(numId.undefinable()).withFactory(() => {}))
                        .addBinding(bind(numId).withFactory(() => 1))
                );

                const result = container.get(numId.nullable().undefinable());
                expectTypeOf(result).toEqualTypeOf<MultiList<number | null | undefined>>();
                expect(result).to.have.members([null, undefined, 1]);
            });

            suite('"multi"', () => {
                test('Returning null is a single null element', async () => {
                    const numId = identifier<number>().named('multi-null').nullable();

                    const container = createContainer(
                        createModule(bind(numId.list('multi')).withFactory(() => null))
                            .addBinding(
                                bind(numId.list('multi')).withAsyncFactory(async () => null)
                            )
                            .addBinding(bind(numId.list('multi')).withFactory(() => []))
                    );

                    expect(await container.getAsync(numId.list())).to.deep.equal([null, null]);
                });

                test('Returning undefined is a single undefined element', () => {
                    const numId = identifier<number>().named('multi-undefined').undefinable();

                    const container = createContainer(
                        createModule(bind(numId.list('multi')).withFactory(() => {}))
                    );

                    expect(container.get(numId.list())).to.deep.equal([undefined]);
                });

                test('Returning null for non-nullable is rejected', () => {
                    const numId = identifier<number>().named('multi-non-null').list('multi');

                    expect(() =>
                        createContainer(
                            createModule(bind(numId).withFactory(() => null as unknown as number[]))
                        ).get(numId)
                    ).to.throw(HaywireNullResponseError);
                });

                test('Each element is validated', () => {
                    const numId = identifier<number>().named('multi-elements').list('multi');

                    expect(() =>
                        createContainer(
                            createModule(
                                bind(numId).withFactory(() => [1, null] as unknown as number[])
                            )
                        ).get(numId)
                    ).to.throw(HaywireNullResponseError);
                });

                test('Non-array response is rejected', async () => {
                    const numId = identifier<number>().named('multi-non-array').list('multi');

                    expect(() =>
                        createContainer(
                            createModule(bind(numId).withFactory(() => 5 as unknown as number[]))
                        ).get(numId)
                    )
                        .to.throw(HaywireListResponseError)
                        .contains({
                            message:
                                'Non-array value returned by list provider: haywire-id(named: multi-non-array, list)',
                            value: 5,
                        });

                    await expect(
                        createContainer(
                            createModule(
                                bind(numId).withAsyncFactory(async () => 5 as unknown as number[])
                            )
                        ).getAsync(numId)
                    ).to.be.rejectedWith(HaywireListResponseError);
                });
            });
        });

        suite('Ordering', () => {
            test('Elements come in binding order', async () => {
                const letterId = identifier<string>().named('binding-order').list();
                const first = createModule(
                    bind(letterId).withAsyncFactory(async () => {
                        await setTimeout(10);
                        return 'a';
                    })
                ).addBinding(bind(letterId.list('multi')).withFactory(() => ['c', 'b']));
                const second = createModule(bind(letterId).withFactory(() => 'e')).addBinding(
                    bind(letterId).withAsyncFactory(async () => 'd')
                );

                expect(
                    await createContainer(first.mergeModule(second)).getAsync(letterId)
                ).to.deep.equal(['a', 'c', 'b', 'e', 'd']);
                expect(
                    await createContainer(second.mergeModule(first)).getAsync(letterId)
                ).to.deep.equal(['e', 'd', 'a', 'c', 'b']);
                expect(
                    await createContainerFactory(first)
                        .bindInstance(letterId, 'z')
                        .bindInstance(letterId, 'y')
                        .toContainer()
                        .getAsync(letterId)
                ).to.deep.equal(['a', 'c', 'b', 'z', 'y']);
            });

            test('Elements from a single provider retain their order', async () => {
                const letterId = identifier<string>().named('letters');
                const outId = identifier<string[]>().named('letters-out');

                const container = createContainer(
                    createModule(
                        bind(letterId.list('multi')).withAsyncFactory(async () => {
                            await setTimeout(10);
                            return ['c', 'a', 'b'];
                        })
                    )
                        .addBinding(bind(letterId.list()).withAsyncFactory(async () => 'x'))
                        .addBinding(bind(letterId.list()).withFactory(() => 'y'))
                        .addBinding(
                            bind(outId)
                                .withDependencies([letterId.list()])
                                .withProvider(letters => letters)
                        )
                );

                for (const result of [
                    await container.getAsync(letterId.list()),
                    await container.getAsync(outId),
                ]) {
                    expect(result).to.deep.equal(['c', 'a', 'b', 'x', 'y']);
                }
            });

            test('Multiple failing elements are all reported', async () => {
                const numId = identifier<number>().named('failures').list();
                const outId = identifier<number[]>().named('failures-out');

                const container = createContainer(
                    createModule(
                        bind(numId).withAsyncFactory(async () => {
                            throw new Error('first');
                        })
                    )
                        .addBinding(
                            bind(numId).withAsyncFactory(async () => {
                                throw new Error('second');
                            })
                        )
                        .addBinding(
                            bind(outId)
                                .withDependencies([numId])
                                .withProvider(nums => nums)
                        )
                );

                const err = await catchThrown(async () => container.getAsync(outId));
                expect(err).to.be.an.instanceOf(HaywireMultiError);
                expect((err as HaywireMultiError).causes).to.have.lengthOf(2);
            });
        });

        suite('Deferred dependencies through list elements', () => {
            for (const isSynchronous of [true, false]) {
                suite(isSynchronous ? 'sync' : 'async', () => {
                    const buildModule = () => {
                        const itemId = identifier<string>().named('item').list();
                        const summaryId = identifier<string[]>().named('summary');
                        const lateSummaries: Promise<string[]>[] = [];

                        const module = createModule(
                            bind(itemId)
                                .withDependencies([summaryId.deferred()])
                                .withProvider(summary => {
                                    lateSummaries.push(summary);
                                    return 'a';
                                })
                        )
                            .addBinding(
                                isSynchronous
                                    ? bind(itemId).withFactory(() => 'b')
                                    : bind(itemId).withAsyncFactory(async () => 'b')
                            )
                            .addBinding(
                                bind(summaryId)
                                    .withDependencies([itemId])
                                    .withProvider(items => items)
                            );
                        return { itemId, summaryId, lateSummaries, module };
                    };

                    test('Deferred dependency in an element receives the full list', async () => {
                        const { itemId, lateSummaries, module } = buildModule();
                        const container = createContainer(module);
                        expect(isSyncContainer(container)).to.equal(isSynchronous);

                        const result = await container.getAsync(itemId);
                        expect(result).to.have.members(['a', 'b']);
                        expect(lateSummaries).to.have.lengthOf(1);
                        expect(await lateSummaries[0]).to.have.members(['a', 'b']);
                    });

                    test('Deferred dependency when list is requested as a dependency', async () => {
                        const { summaryId, lateSummaries, module } = buildModule();
                        const container = createContainer(module);

                        const result = await container.getAsync(summaryId);
                        expect(result).to.have.members(['a', 'b']);
                        expect(lateSummaries).to.have.lengthOf(1);
                        expect(await lateSummaries[0]).to.equal(result);
                    });

                    const selfId = identifier<number>().named('self').list();
                    const outId = identifier<number[]>().named('self-out');
                    const firstSelf = isSynchronous
                        ? bind(selfId).withFactory(() => 1)
                        : bind(selfId).withAsyncFactory(async () => 1);

                    test('Element defers to its own list', async () => {
                        const lateLists: Promise<number[]>[] = [];

                        const container = createContainer(
                            createModule(firstSelf)
                                .addBinding(
                                    bind(selfId)
                                        .withDependencies([selfId.deferred()])
                                        .withProvider(list => {
                                            lateLists.push(list);
                                            return 2;
                                        })
                                )
                                .addBinding(
                                    bind(outId)
                                        .withDependencies([selfId])
                                        .withProvider(list => list)
                                )
                        );

                        const listResult = await container.getAsync(selfId);
                        expect(listResult).to.have.members([1, 2]);
                        expect(await lateLists[0]).to.equal(listResult);

                        const outResult = await container.getAsync(outId);
                        expect(outResult).to.have.members([1, 2]);
                        expect(await lateLists[1]).to.equal(outResult);
                        expect(lateLists).to.have.lengthOf(2);
                    });
                });
            }
        });
    });

    suite('Supplier back to a binding still creating its deferred dependency', () => {
        interface Parent {
            readonly child: Promise<Child>;
        }
        interface Child {
            readonly parent: Parent;
        }
        const parentId = identifier<Parent>().named('parent');
        const childId = identifier<Child>().named('child');

        const buildModule = ({
            scope,
            propagateScope,
            fail = false,
        }: {
            readonly scope: typeof requestScope | typeof singletonScope;
            readonly propagateScope: boolean;
            readonly fail?: boolean;
        }) =>
            createModule(
                bind(parentId)
                    .withDependencies([childId.deferred()])
                    .withProvider(child => ({ child }))
                    .scoped(scope)
            ).addBinding(
                bind(childId)
                    .withDependencies([parentId.supplier({ sync: false, propagateScope })])
                    .withAsyncProvider(async getParent => {
                        const parent = await getParent();
                        if (fail) {
                            throw new Error('child failed');
                        }
                        return { parent };
                    })
            );

        for (const [name, scope, propagateScope] of [
            ['singleton', singletonScope, false],
            ['singleton', singletonScope, true],
            ['request', requestScope, true],
        ] as const) {
            test(`${name} with ${propagateScope ? 'a propagating' : 'an'} async supplier`, async () => {
                const container = createContainer(buildModule({ scope, propagateScope }));
                container.check();

                const parent = await container.getAsync(parentId);
                const child = await parent.child;
                expect(child.parent).to.equal(parent);
            });
        }

        test('With other dependencies besides the deferred one', async () => {
            const nameId = identifier<string>().named('name');
            const container = createContainer(
                createModule(
                    bind(parentId)
                        .withDependencies([childId.deferred(), nameId])
                        .withProvider(child => ({ child }))
                        .scoped(singletonScope)
                )
                    .addBinding(bind(nameId).withInstance('<name>'))
                    .addBinding(
                        bind(childId)
                            .withDependencies([parentId.supplier('async')])
                            .withAsyncProvider(async getParent => ({ parent: await getParent() }))
                    )
            );

            const parent = await container.getAsync(parentId);
            const child = await parent.child;
            expect(child.parent).to.equal(parent);
        });

        test('A separate request still waits for the deferred dependency', async () => {
            const { promise: childStarted, resolve: startChild } = Promise.withResolvers<void>();
            const { promise: childReleased, resolve: releaseChild } = Promise.withResolvers<void>();
            const events: string[] = [];

            const container = createContainer(
                createModule(
                    bind(parentId)
                        .withDependencies([childId.deferred()])
                        .withProvider(child => ({ child }))
                        .scoped(singletonScope)
                ).addBinding(
                    bind(childId)
                        .withDependencies([parentId.supplier('async')])
                        .withAsyncProvider(async getParent => {
                            const parent = await getParent();
                            startChild();
                            await childReleased;
                            events.push('child created');
                            return { parent };
                        })
                )
            );

            const first = container.getAsync(parentId);
            await childStarted;
            const second = (async () => {
                const parent = await container.getAsync(parentId);
                events.push('separate request resolved');
                return parent;
            })();
            await setTimeout(0);
            releaseChild();

            expect(await second).to.equal(await first);
            expect(events).to.deep.equal(['child created', 'separate request resolved']);
        });

        test('A failed deferred dependency still rejects, and evicts the cached value', async () => {
            const container = createContainer(
                buildModule({ scope: singletonScope, propagateScope: false, fail: true })
            );

            for (let i = 0; i < 2; i++) {
                const err = await catchThrown(async () => container.getAsync(parentId));
                expect(err).to.be.an.instanceOf(HaywireProviderError);
            }
        });
    });

    suite('Regression guards', () => {
        test('Async request for a non-list output returns the value, not an array', async () => {
            const container = createContainer(
                createModule(bind(A).withAsyncFactory(async () => new A()))
            );

            const a = await container.getAsync(A);
            expectTypeOf(a).toEqualTypeOf<A>();
            expect(a).to.be.an.instanceOf(A);
            expect(Array.isArray(a)).to.equal(false);
        });

        test('Circular check reports every unsafe dependency path', () => {
            // A has two independent unsafe cycles (via B and via C). Both must be reported,
            // not just the first one encountered.
            const module = createModule(
                bind(A)
                    .withDependencies([identifier(B).deferred(), identifier(C).deferred()])
                    .withProvider((...params) => new A(...params))
            )
                .addBinding(
                    bind(B)
                        .withDependencies([identifier(A).supplier()])
                        .withProvider((...params) => new B(...params))
                )
                .addBinding(
                    bind(C)
                        .withDependencies([identifier(A).supplier()])
                        .withProvider((...params) => new C(...params))
                );

            expect(() => {
                createContainer(module).wire();
            })
                .to.throw(HaywireCircularDependencyError)
                .with.property('circularChains')
                .that.has.lengthOf(2);
        });

        test('Self-referential deferred dependency resolves in a sync container', async () => {
            const container = createContainer(
                createModule(
                    bind(LinkedList)
                        .withDependencies([identifier(LinkedList).deferred()])
                        .withProvider(late => {
                            const node = new LinkedList(null);
                            void late.then(value => {
                                node.next = value;
                            });
                            return node;
                        })
                )
            );
            expect(container).to.be.an.instanceOf(SyncContainer);

            const node = container.get(LinkedList);
            // Deferred dependencies resolve on the next microtask, even synchronously.
            await setTimeout(0);
            expect(node.next).to.equal(node);
        });

        test('Circular deferred dependency reuses the cached dependency in a sync container', async () => {
            // A depends on a deferred dependency on B; B depends on A directly. When the deferred
            // resolves B, its own dependency on A must be served from the request's deferred
            // cache (the already-created A) rather than instantiated afresh.
            let capturedA: A | undefined;
            const container = createContainer(
                createModule(
                    bind(A)
                        .withDependencies([identifier(B).deferred()])
                        .withProvider(lateB => {
                            const a = new A();
                            void lateB.then(() => {});
                            return a;
                        })
                ).addBinding(
                    bind(B)
                        .withDependencies([A])
                        .withProvider(a => {
                            capturedA = a;
                            return new B();
                        })
                )
            );
            expect(container).to.be.an.instanceOf(SyncContainer);

            const a = container.get(A);
            await setTimeout(0);
            expect(capturedA).to.equal(a);
        });

        test('Circular deferred dependency reuses the cached dependency in an async container', async () => {
            // Same reuse as the sync case, but an async provider routes it through the async
            // implementation path, which keeps its own deferred cache.
            let capturedA: A | undefined;
            const container = createContainer(
                createModule(
                    bind(A)
                        .withDependencies([identifier(B).deferred()])
                        .withAsyncProvider(async lateB => {
                            const a = new A();
                            void lateB.then(() => {});
                            return a;
                        })
                ).addBinding(
                    bind(B)
                        .withDependencies([A])
                        .withProvider(a => {
                            capturedA = a;
                            return new B();
                        })
                )
            );
            expect(container).to.be.an.instanceOf(Container);
            expect(container).to.not.be.an.instanceOf(SyncContainer);

            const a = await container.getAsync(A);
            await setTimeout(0);
            expect(capturedA).to.equal(a);
        });

        test('Supplier opens a fresh supplier scope on each invocation', () => {
            const supplierId = identifier<{ supply: Supplier<A> }>().named('reg-supplier');

            const container = createContainer(
                createModule(
                    bind(supplierId)
                        .withDependencies([identifier(A).supplier()])
                        .withProvider(supply => ({ supply }))
                )
                    .addBinding(
                        bind(A)
                            .withDependencies([C])
                            .withProvider(c => new A(c))
                    )
                    .addBinding(bind(C).withConstructorFactory().scoped(isolatedRequestScope))
            );

            const { supply } = container.get(supplierId);
            const a1 = supply();
            const a2 = supply();
            // A non-propagating supplier starts a new request each call, so the supplier-scoped
            // C is freshly created rather than leaking from a previously captured scope cache.
            expect(a1).to.not.equal(a2);
            expect(a1.params[0]).to.not.equal(a2.params[0]);
        });
    });

    suite('Describing', () => {
        const urlId = identifier<string>('DB_URL');
        const pluginId = identifier<string>('<plugin>').list();
        const describedModule = createModule(
            bind(A)
                .withDependencies([B, identifier(C).supplier(), identifier(D).deferred()])
                .withConstructorProvider()
                .scoped(singletonScope)
        )
            .addBinding(
                bind(B)
                    .withDependencies([pluginId, urlId])
                    .withAsyncProvider(async () => new B())
            )
            .addBinding(bind(C).withConstructorFactory())
            .addBinding(
                bind(D)
                    .withDependencies([identifier(C).supplier('async')])
                    .withConstructorProvider()
            )
            .addBinding(bind(pluginId).withInstance('x'))
            .addBinding(bind(pluginId).withFactory(() => 'y'));
        // @ts-expect-error
        const container = createContainer(describedModule); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

        test('describe', () => {
            const { bindings } = container.describe();
            expect(
                bindings.map(binding => ({
                    outputId: binding.outputId.toString(),
                    scope: binding.scope,
                    async: binding.async,
                    dependencies: binding.dependencies.map(({ id, providers }) => ({
                        id: id.toString(),
                        providers: providers.map(provider => provider.toString()),
                    })),
                }))
            ).to.deep.equal([
                {
                    outputId: 'A',
                    scope: singletonScope,
                    async: false,
                    dependencies: [
                        { id: 'B', providers: ['B'] },
                        { id: 'C(supplier(sync))', providers: ['C'] },
                        { id: 'D(deferred)', providers: ['D'] },
                    ],
                },
                {
                    outputId: 'B',
                    scope: transientScope,
                    async: true,
                    dependencies: [
                        {
                            id: '<plugin>(list)',
                            providers: ['<plugin>(list)', '<plugin>(list)'],
                        },
                        { id: 'DB_URL', providers: [] },
                    ],
                },
                { outputId: 'C', scope: transientScope, async: false, dependencies: [] },
                {
                    outputId: 'D',
                    scope: transientScope,
                    async: false,
                    dependencies: [{ id: 'C(supplier(async))', providers: ['C'] }],
                },
                {
                    outputId: '<plugin>(list)',
                    scope: eagerSingletonScope,
                    async: false,
                    dependencies: [],
                },
                {
                    outputId: '<plugin>(list)',
                    scope: transientScope,
                    async: false,
                    dependencies: [],
                },
            ]);
        });

        test('toMermaid', () => {
            expect(container.toMermaid()).to.equal(
                [
                    'flowchart LR',
                    '    b0["A<br/>singleton"]',
                    '    b1["B<br/>transient, async"]',
                    '    b2["C<br/>transient"]',
                    '    b3["D<br/>transient"]',
                    '    b4["#60;plugin#62;(list)<br/>binding 1 of 2, eager-singleton"]',
                    '    b5["#60;plugin#62;(list)<br/>binding 2 of 2, transient"]',
                    '    b0 --> b1',
                    '    b0 -. supplier .-> b2',
                    '    b0 -. deferred .-> b3',
                    '    b1 --> b4',
                    '    b1 --> b5',
                    '    m0["DB_URL<br/>missing"]:::missing',
                    '    b1 --> m0',
                    '    b3 -. async supplier .-> b2',
                    '    classDef missing stroke:#d33,stroke-dasharray:4',
                ].join('\n')
            );
        });

        test('Bindings of one list are numbered, whatever their shape', () => {
            const formatterId = identifier<string>('formatter');
            const listContainer = createContainer(
                createModule(bind(formatterId.list()).withInstance('a'))
                    .addBinding(bind(formatterId.list('multi')).withFactory(() => ['b', 'c']))
                    .addBinding(bind(formatterId.list()).withFactory(() => 'd'))
            );
            expect(listContainer.toMermaid()).to.equal(
                [
                    'flowchart LR',
                    '    b0["formatter(list)<br/>binding 1 of 3, eager-singleton"]',
                    '    b1["formatter(list)<br/>binding 2 of 3, transient"]',
                    '    b2["formatter(list)<br/>binding 3 of 3, transient"]',
                ].join('\n')
            );
        });

        test('The only binding of a list is not numbered', () => {
            const formatterId = identifier<string>('formatter');
            const listContainer = createContainer(
                createModule(bind(formatterId.list()).withFactory(() => 'a'))
            );
            expect(listContainer.toMermaid()).to.equal(
                ['flowchart LR', '    b0["formatter(list)<br/>transient"]'].join('\n')
            );
        });

        test('Missing list dependency', () => {
            const listModule = createModule(
                bind(A).withDependencies([pluginId]).withConstructorProvider()
            ).addBinding(bind(B).withDependencies([pluginId]).withConstructorProvider());
            // @ts-expect-error
            const listContainer = createContainer(listModule); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
            expect(listContainer.describe().bindings[0]!.dependencies).to.deep.equal([
                { id: pluginId, providers: [] },
            ]);
            // Both point at the same missing node
            expect(listContainer.toMermaid()).to.equal(
                [
                    'flowchart LR',
                    '    b0["A<br/>transient"]',
                    '    b1["B<br/>transient"]',
                    '    m0["#60;plugin#62;(list)<br/>missing"]:::missing',
                    '    b0 --> m0',
                    '    b1 --> m0',
                    '    classDef missing stroke:#d33,stroke-dasharray:4',
                ].join('\n')
            );
        });

        test('Describing does not check the container', () => {
            expect(() => {
                container.check();
            }).to.throw(HaywireProviderMissingError, 'DB_URL (needed by B)');
        });
    });
});
