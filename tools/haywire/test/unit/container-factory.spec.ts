import type { MultiList } from 'haywire';
import type { CombineListOutputs } from '#module';
import type { ExpandOutput } from '#types';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    bind,
    ContainerFactory,
    createContainer,
    createContainerFactory,
    createModule,
    identifier,
} from 'haywire';
import { suite, test } from 'mocha-chain';
import {
    HaywireCircularDependencyError,
    HaywireDuplicateOutputError,
    HaywireProviderMissingError,
} from '#errors';

suite('factory', () => {
    class A {
        public readonly a = 'a';
    }
    const aId = identifier<A>();
    class B {
        public readonly b = 'b';
    }
    const bId = identifier(B);
    class C {
        public readonly c = 'c';
    }
    const cId = identifier<C>('c');
    class D {
        public readonly d = 'd';
    }
    const dId = identifier(D).named('d');
    class E {
        public readonly e = 'e';
    }
    const eId = identifier(E);
    class F {
        public readonly f = 'f';
    }
    const fId = identifier(F);

    const module = createModule(
        bind(aId)
            .withDependencies([bId, cId])
            .withProvider(() => new A())
    )
        .addBinding(
            bind(bId)
                .withDependencies([cId, dId.nullable()])
                .withProvider(() => new B())
        )
        .addBinding(
            bind(cId)
                .withDependencies([
                    dId.undefinable(),
                    eId.deferred(),
                    fId.nullable().undefinable().supplier(),
                ])
                .withProvider(() => new C())
        );

    test('Cannot create container', () => {
        // @ts-expect-error
        createContainer(module); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

        const factory = createContainerFactory(module);

        expect(() => {
            // @ts-expect-error
            factory.toContainer();
        })
            .to.throw(HaywireProviderMissingError)
            .that.contains({
                message:
                    'Providers missing for container: D(named: d, nullable) (needed by B), D(named: d, undefinable) (needed by c), E (needed by c), F(nullable, undefinable) (needed by c)',
            });

        // The type errors name the same dependencies
        type Missing =
            | [type: D | null, named: 'd']
            | [type: D | undefined, named: 'd']
            | [type: E, named: null]
            | [type: F | null | undefined, named: null];
        expectTypeOf(ContainerFactory.createContainer<typeof factory>)
            .parameter(0)
            .toHaveProperty('missingDependencies')
            .toEqualTypeOf<Missing>();
        expectTypeOf<Parameters<typeof factory.toContainer>>()
            .toHaveProperty('missingDependencies')
            .toEqualTypeOf<Missing>();
    });

    test('Checking and wiring validate the module', () => {
        const aNumId = identifier<number>().named('a');
        const bNumId = identifier<number>().named('b');
        const circularModule = createModule(
            bind(aNumId)
                .withDependencies([bNumId])
                .withProvider(b => b)
        ).addBinding(
            bind(bNumId)
                .withDependencies([aNumId])
                .withProvider(a => a)
        );
        const factory = createContainerFactory(circularModule);

        expect(() => {
            factory.check();
        }).to.throw(HaywireCircularDependencyError);
        expect(() => {
            factory.wire();
        }).to.throw(HaywireCircularDependencyError);
    });

    suite('sync', () => {
        const factory = createContainerFactory(module);
        factory.check();
        factory.wire();

        suite('register', () => {
            const fulfilledFactory = factory
                .bindInstance(dId, new D())
                .bindInstance(E, new E())
                .bindInstance(fId.nullable(), null);

            const extraId = identifier<number>();
            const withExtras = fulfilledFactory
                .bindInstance(A, new A())
                .bindInstance(D, new D())
                .bindInstance(eId.named('e'), new E())
                .bindInstance(extraId.nullable().deferred(), 123);

            test('toContainer', () => {
                const container = fulfilledFactory.toContainer();
                expectTypeOf(container).toEqualTypeOf(createContainer(fulfilledFactory));

                expect(container.get(aId)).to.be.an.instanceOf(A);
                expect(container.get(E)).to.equal(container.get(eId));
                expect(container.get(fId.nullable())).to.equal(null);

                const extrasContainer = withExtras.toContainer();
                expect(extrasContainer.get(E)).to.equal(container.get(eId));
                expect(extrasContainer.get(eId.named('e').nullable())).to.be.an.instanceOf(E);
                expect(extrasContainer.get(extraId.nullable())).to.equal(123);

                expect(() => {
                    // @ts-expect-error
                    container.get(fId);
                }).to.throw(HaywireProviderMissingError);
                expect(() => {
                    // @ts-expect-error
                    extrasContainer.get(extraId);
                }).to.throw(HaywireProviderMissingError);
            });

            test('Do not duplicate outputs', () => {
                // Part of original outputs
                expect(() => {
                    // @ts-expect-error
                    factory.bindInstance(aId, new A());
                }).to.throw(HaywireDuplicateOutputError);

                // Duplicate register
                expect(() => {
                    // @ts-expect-error
                    factory.bindInstance(dId, new D()).bindInstance(dId, new D());
                })
                    .to.throw(HaywireDuplicateOutputError)
                    .with.property('outputIds')
                    .that.deep.equals([dId]);
            });

            test('Bound instances does not match type', () => {
                // Not matching type
                // @ts-expect-error
                factory.bindInstance(dId, new E()); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                // @ts-expect-error
                factory.bindInstance(F, null);
            });

            test('Output does not fully satisfy dependencies', () => {
                // Does not fully satisfy dependencies
                expect(() => {
                    // @ts-expect-error
                    factory.bindInstance(eId.nullable(), new E());
                })
                    .to.throw(HaywireProviderMissingError)
                    .that.deep.includes({
                        message:
                            'Providers missing for container: E (only bound as E(nullable), needed by c)',
                        dependencyIds: [eId],
                    });
            });
        });
    });

    suite('async', () => {
        const factory = createContainerFactory(
            module.addBinding(
                bind(identifier<number>().nullable().named('async')).withAsyncFactory(() => null)
            )
        );

        suite('register', () => {
            const fulfilledFactory = factory
                .bindInstance(dId, new D())
                .bindInstance(E, new E())
                .bindInstance(fId.nullable(), null);

            const extraId = identifier<number>();
            const withExtras = fulfilledFactory
                .bindInstance(A, new A())
                .bindInstance(D, new D())
                .bindInstance(eId.named('e'), new E())
                .bindInstance(extraId.nullable().deferred(), 123);

            test('toContainer', async () => {
                const container = fulfilledFactory.toContainer();
                expectTypeOf(container).toEqualTypeOf(createContainer(fulfilledFactory));

                expect(await container.getAsync(aId)).to.be.an.instanceOf(A);
                expect(await container.getAsync(E)).to.equal(await container.getAsync(eId));
                expect(await container.getAsync(fId.nullable())).to.equal(null);

                const extrasContainer = withExtras.toContainer();
                expect(await extrasContainer.getAsync(E)).to.equal(await container.getAsync(eId));
                expect(
                    await extrasContainer.getAsync(eId.named('e').nullable())
                ).to.be.an.instanceOf(E);
                expect(await extrasContainer.getAsync(extraId.nullable())).to.equal(123);

                await expect(
                    // @ts-expect-error
                    container.getAsync(fId)
                ).to.be.rejectedWith(HaywireProviderMissingError);
                await expect(
                    // @ts-expect-error
                    extrasContainer.getAsync(extraId)
                ).to.be.rejectedWith(HaywireProviderMissingError);
            });
        });
    });

    suite('list', () => {
        const numListId = identifier<number>().named('nums').list();
        const sumId = identifier<number>().named('sum');
        const sumBinding = bind(sumId)
            .withDependencies([numListId])
            .withProvider(nums => nums.reduce((total, num) => total + num, 0));

        test('Module list outputs satisfy dependencies', () => {
            const factory = createContainerFactory(
                createModule(bind(numListId).withFactory(() => 1)).addBinding(sumBinding)
            );

            const container = factory.toContainer();
            expect(container.get(sumId)).to.equal(1);
            expect(container.get(numListId)).to.deep.equal([1]);
        });

        test('Registered elements are added to module elements', () => {
            const factory = createContainerFactory(
                createModule(bind(numListId).withFactory(() => 1)).addBinding(sumBinding)
            );
            factory.wire();

            const container = factory
                .bindInstance(numListId, 2)
                .bindInstance(numListId, 3)
                .toContainer();
            expect(container.get(sumId)).to.equal(6);
            expect(container.get(numListId)).to.have.members([1, 2, 3]);
        });

        test('Missing list is satisfied by registering elements', () => {
            const factory = createContainerFactory(createModule(sumBinding));

            expect(() => {
                // @ts-expect-error
                factory.toContainer();
            }).to.throw(HaywireProviderMissingError);

            const container = factory
                .bindInstance(numListId, 2)
                .bindInstance(numListId, 3)
                .toContainer();
            const nums = container.get(numListId);
            expectTypeOf(nums).toEqualTypeOf<MultiList<number>>();
            expect(nums).to.have.members([2, 3]);
            expect(container.get(sumId)).to.equal(5);
        });

        test('Register "multi" elements', () => {
            const factory = createContainerFactory(createModule(sumBinding));

            const container = factory
                .bindInstance(numListId.list('multi'), [1, 2])
                .bindInstance(numListId.list('multi'), [])
                .toContainer();
            expect(container.get(numListId)).to.have.members([1, 2]);
            expect(container.get(sumId)).to.equal(3);

            const nullableId = identifier<number>().named('nullable-nums').nullable();
            const nullableContainer = createContainerFactory(
                createModule(bind(sumId).withFactory(() => 0))
            )
                .bindInstance(nullableId.list('multi'), null)
                .toContainer();
            expect(nullableContainer.get(nullableId.list())).to.deep.equal([null]);
        });

        test('Combined outputs are only those every element satisfies', () => {
            type NullableOutputs = ExpandOutput<number, null, 'n', true, true, false>;
            type UndefinableOutputs = ExpandOutput<number, null, 'n', true, false, true>;
            type LaxestOutputs = ExpandOutput<number, null, 'n', true, true, true>;
            type OtherOutputs = ExpandOutput<string, null, 'o', true, false, false>;

            expectTypeOf<
                CombineListOutputs<NullableOutputs, UndefinableOutputs>
            >().toEqualTypeOf<LaxestOutputs>();
            expectTypeOf<
                CombineListOutputs<NullableOutputs | OtherOutputs, UndefinableOutputs>
            >().toEqualTypeOf<LaxestOutputs | OtherOutputs>();
        });

        test('Container has the same outputs as a module with the same elements', () => {
            const listId = identifier<number>().named('combined-nums').list();
            const nullableBinding = bind(listId.nullable()).withInstance(null);
            const baseModule = createModule(bind(sumId).withInstance(0)).addBinding(
                nullableBinding
            );

            const factoryContainer = createContainerFactory(baseModule)
                .bindInstance(numListId, 1)
                .bindInstance(listId.undefinable(), undefined)
                .bindInstance(listId, 2)
                .toContainer();
            const moduleContainer = baseModule
                .addBinding(bind(numListId).withInstance(1))
                .addBinding(bind(listId.undefinable()).withInstance(undefined))
                .addBinding(bind(listId).withInstance(2))
                .toContainer();

            expectTypeOf(factoryContainer).toEqualTypeOf(moduleContainer);
            expect(factoryContainer.get(listId.nullable().undefinable())).to.have.members(
                moduleContainer.get(listId.nullable().undefinable())
            );
        });

        test('Registered elements must satisfy list dependencies', () => {
            const factory = createContainerFactory(createModule(sumBinding));

            expect(() => {
                // @ts-expect-error
                factory.bindInstance(numListId.nullable(), null);
            })
                .to.throw(HaywireProviderMissingError)
                .with.property('dependencyIds')
                .that.deep.equals([numListId]);

            expect(() => {
                // @ts-expect-error
                factory.bindInstance(numListId, 1).bindInstance(numListId.nullable(), null);
            }).to.throw(HaywireProviderMissingError);

            const satisfiedFactory = createContainerFactory(
                createModule(bind(numListId).withFactory(() => 1)).addBinding(sumBinding)
            );
            expect(() => {
                // @ts-expect-error
                satisfiedFactory.bindInstance(numListId.nullable(), null);
            }).to.throw(HaywireProviderMissingError);
        });

        test('Laxer elements restrict requestable ids', () => {
            const otherListId = identifier<number>().named('others').list();
            const factory = createContainerFactory(createModule(bind(sumId).withFactory(() => 0)));
            factory.wire();

            const strictContainer = factory.bindInstance(otherListId, 1).toContainer();
            expect(strictContainer.get(otherListId)).to.deep.equal([1]);

            const laxContainer = factory
                .bindInstance(otherListId, 1)
                .bindInstance(otherListId.nullable(), null)
                .toContainer();
            expect(laxContainer.get(otherListId.nullable())).to.have.members([1, null]);
            expect(() => {
                // @ts-expect-error
                laxContainer.get(otherListId);
            }).to.throw(HaywireProviderMissingError);
        });

        test('A missing id names elements that need it once', () => {
            const pluginListId = identifier<number>('plugins').list();
            const configId = identifier<string>('config');
            const factory = createContainerFactory(
                createModule(
                    bind(pluginListId)
                        .withDependencies([configId])
                        .withProvider(() => 1)
                ).addBinding(
                    bind(pluginListId)
                        .withDependencies([configId])
                        .withProvider(() => 2)
                )
            );

            expect(() => {
                // @ts-expect-error
                factory.toContainer();
            })
                .to.throw(HaywireProviderMissingError)
                .that.contains({
                    message: 'Providers missing for container: config (needed by plugins(list))',
                });
        });

        test('Module list too lax for dependency cannot be satisfied', () => {
            const laxModule = createModule(bind(numListId.nullable()).withFactory(() => null));
            // @ts-expect-error
            const invalidModule = laxModule.addBinding(sumBinding);
            const factory = createContainerFactory(invalidModule);

            expect(() => {
                // @ts-expect-error
                factory.toContainer();
            }).to.throw(HaywireProviderMissingError);
            expect(() => factory.bindInstance(numListId, 1)).to.throw(HaywireProviderMissingError);
        });

        test('Async', async () => {
            const factory = createContainerFactory(
                createModule(bind(numListId).withAsyncFactory(async () => 1)).addBinding(sumBinding)
            );

            const container = factory.bindInstance(numListId, 2).toContainer();
            expect(await container.getAsync(sumId)).to.equal(3);
        });
    });

    suite('Module outputs', () => {
        test('Supplier and deferred dependencies are satisfied by module outputs', () => {
            const numId = identifier<number>().named('num');
            const outId = identifier<number>().named('out');

            const container = createContainerFactory(
                createModule(bind(numId).withFactory(() => 1)).addBinding(
                    bind(outId)
                        .withDependencies([numId.supplier(), numId.deferred()])
                        .withProvider(supplier => supplier() + 1)
                )
            ).toContainer();

            expect(container.get(outId)).to.equal(2);
        });

        test('Module binding too lax for dependency is not replaced', () => {
            const numId = identifier<number>().named('lax');
            const outId = identifier<number>().named('lax-out');

            const laxModule = createModule(bind(numId.nullable()).withFactory(() => 1));
            const invalidModule = laxModule.addBinding(
                // @ts-expect-error
                bind(outId)
                    .withDependencies([numId])
                    .withProvider(num => num)
            );
            const factory = createContainerFactory(invalidModule);

            expect(factory.describe().bindings[0]).to.include({
                outputId: numId.nullable(),
                unbound: false,
            });
            expect(() => {
                // @ts-expect-error
                factory.toContainer();
            }).to.throw(HaywireProviderMissingError);
            expect(() => {
                // @ts-expect-error
                factory.bindInstance(numId, 1);
            }).to.throw(HaywireDuplicateOutputError);
        });
    });

    suite('Describing', () => {
        class Handler {
            public readonly handler = true;
        }
        const requestId = identifier<{ url: string }>('Request');
        const userId = identifier<{ id: string }>('User');
        const pluginId = identifier<string>('plugin').list();
        const factory = createContainerFactory(
            createModule(
                bind(Handler)
                    .withDependencies([requestId, userId.nullable(), pluginId])
                    .withProvider(() => new Handler())
            )
        );
        const partial = factory.bindInstance(requestId, { url: '/' });

        test('describe', () => {
            expect(
                partial.describe().bindings.map(({ outputId, unbound, dependencies }) => ({
                    unbound,
                    outputId: outputId.toString(),
                    providers: dependencies.map(({ providers }) =>
                        providers.map(provider => provider.toString())
                    ),
                }))
            ).to.deep.equal([
                {
                    unbound: false,
                    outputId: 'Handler',
                    providers: [['Request'], ['User(nullable)'], ['plugin(list)']],
                },
                // A bound instance takes its placeholder's place
                { unbound: false, outputId: 'Request', providers: [] },
                // Placeholders for the ids still to be bound
                { unbound: true, outputId: 'User(nullable)', providers: [] },
                { unbound: true, outputId: 'plugin(list)', providers: [] },
            ]);
        });

        test('A placeholder is as lax as every dependency on it allows', () => {
            const valueId = identifier<string>('Value');
            const { bindings } = createContainerFactory(
                createModule(
                    bind(Handler)
                        .withDependencies([valueId.undefinable(), valueId.nullable().undefinable()])
                        .withProvider(() => new Handler())
                )
            ).describe();

            expect(bindings[1]).to.include({
                outputId: valueId.undefinable(),
                async: false,
                unbound: true,
            });
        });

        test('Binding keeps the order', () => {
            const { bindings } = partial
                .bindInstance(pluginId, 'a')
                .bindInstance(pluginId, 'b')
                .bindInstance(userId, { id: 'user' })
                .describe();

            expect(bindings.map(({ outputId }) => outputId.toString())).to.deep.equal([
                'Handler',
                'Request',
                'User',
                'plugin(list)',
                'plugin(list)',
            ]);
        });

        test('toMermaid', () => {
            expect(partial.toMermaid()).to.equal(
                [
                    'flowchart LR',
                    '    b0["Handler<br/>transient"]',
                    '    b1["Request<br/>eager-singleton"]',
                    '    b2["User(nullable)<br/>bindInstance()"]:::unbound',
                    '    b3["plugin(list)<br/>bindInstance()"]:::unbound',
                    '    b0 --> b1',
                    '    b0 --> b2',
                    '    b0 --> b3',
                    '    classDef unbound stroke-dasharray:4',
                ].join('\n')
            );
        });

        test('Describing does not change the factory', () => {
            partial.describe();
            partial.toMermaid();
            const container = partial
                .bindInstance(userId, { id: 'user' })
                .bindInstance(pluginId, 'a')
                .toContainer();
            expect(container.get(Handler)).to.be.instanceOf(Handler);
            expect(container.describe().bindings.every(({ unbound }) => !unbound)).to.equal(true);
            expect(container.toMermaid()).to.not.include('unbound');
        });
    });
});
