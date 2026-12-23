import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import {
    bind,
    Container,
    createContainer,
    createModule,
    HaywireContainerValidationError,
    HaywireModuleValidationError,
    identifier,
    Module,
    SyncContainer,
} from 'haywire';
import { suite, test } from 'mocha-chain';

suite('module', () => {
    const aOrBId = identifier<'a' | 'b'>('<custom-name>').named('AorB').nullable().undefinable();
    const numberId = identifier<number>().named('num');
    abstract class Foo {
        // eslint-disable-next-line @typescript-eslint/class-methods-use-this -- Only gives the class its shape
        public doFoo() {
            return true;
        }
    }
    class Bar extends Foo {
        protected constructor() {
            super();
        }
        // eslint-disable-next-line @typescript-eslint/class-methods-use-this -- Only gives the class its shape
        public doBar() {
            return 'bar';
        }
    }
    class Baz {
        protected readonly baz: number;
        public constructor(baz: number) {
            this.baz = baz;
        }
    }

    const uniqueSym = Symbol('abc');

    const aOrBBinding = bind(aOrBId)
        .withDependencies([aOrBId.deferred()])
        .withProvider(() => 'a');
    const numberBinding = bind(numberId).withInstance(123);
    const fooBinding = bind(identifier(Foo).nullable().undefinable().named(uniqueSym))
        .withDependencies([identifier(Bar).nullable()])
        .withProvider(bar => bar);
    const barBinding = bind(Bar).withFactory(() => {
        class Extends extends Bar {
            public constructor() {
                super();
            }
        }
        return new Extends();
    });
    const bazBinding = bind(Baz)
        .withDependencies([numberId.supplier(), aOrBId.supplier()])
        .withAsyncProvider(numSupplier => new Baz(numSupplier()));

    suite('fromBinding', () => {
        const aOrBModule = Module.fromBinding(aOrBBinding);
        const numberModule = Module.fromBinding(numberBinding);
        const fooModule = Module.fromBinding(fooBinding);
        const barModule = createModule(barBinding);
        const bazModule = createModule(bazBinding);

        Module.fromBinding(
            bind(numberId)
                .withDependencies([numberId])
                .withProvider(() => 1)
        );
        Module.fromBinding(
            // @ts-expect-error
            bind(numberId.nullable())
                .withDependencies([numberId])
                .withProvider(() => 1)
        );

        expect(createContainer(aOrBModule)).to.be.an.instanceOf(SyncContainer);
        expectTypeOf(createContainer(aOrBModule)).toHaveProperty('get');

        createContainer(numberModule);

        // @ts-expect-error
        createContainer(bazModule); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

        test('The type error names the dependencies with no binding', () => {
            type Missing =
                | [type: 'a' | 'b' | null | undefined, named: 'AorB']
                | [type: number, named: 'num'];
            expectTypeOf<
                Parameters<
                    typeof Module.createContainer<typeof bazModule>
                >[0]['missingDependencies']
            >().toEqualTypeOf<Missing>();
            expectTypeOf<
                ThisParameterType<typeof bazModule.toContainer>['missingDependencies']
            >().toEqualTypeOf<Missing>();
        });

        suite('addBinding', () => {
            const module = aOrBModule.addBinding(numberBinding).addBinding(fooBinding);
            expectTypeOf(module).toEqualTypeOf(
                fooModule.addBinding(numberBinding).addBinding(aOrBBinding)
            );

            // @ts-expect-error
            createContainer(module); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

            const withBarModule = module.addBinding(barBinding);
            // @ts-expect-error
            fooModule.addBinding(barBinding.undefinable());

            expect(createContainer(withBarModule)).to.be.an.instanceOf(SyncContainer);
            expectTypeOf(createContainer(withBarModule)).toHaveProperty('get');

            const withBazModule = withBarModule.addBinding(bazBinding);

            expect(createContainer(withBazModule)).to.be.an.instanceOf(Container);
            expect(createContainer(withBazModule)).to.not.be.an.instanceOf(SyncContainer);
            expectTypeOf(createContainer(withBazModule)).not.toHaveProperty('getSync');

            const dupeNumberBinding = bind(
                identifier<number>().nullable().undefinable().supplier().deferred()
            ).withInstance(4);
            numberModule.addBinding(dupeNumberBinding);
            numberModule.addBinding(dupeNumberBinding.named('<name>'));

            withBazModule.addBinding(dupeNumberBinding);
            withBazModule.addBinding(dupeNumberBinding.named('<name>'));

            bazModule.addBinding(numberBinding);
            numberModule.addBinding(bazBinding);
            fooModule.addBinding(dupeNumberBinding);

            const dependencyOnUnnamedFoo = withBarModule.addBinding(
                bind(identifier<'<val>'>())
                    .withDependencies([Foo])
                    .withProvider(() => '<val>')
            );
            // @ts-expect-error
            createContainer(dependencyOnUnnamedFoo); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

            test('Do not allow duplicate outputs', () => {
                // @ts-expect-error
                numberModule.addBinding(dupeNumberBinding.named('num'));

                // @ts-expect-error
                withBazModule.addBinding(dupeNumberBinding.named('num'));

                expect(() => {
                    // @ts-expect-error
                    aOrBModule.addBinding(aOrBBinding);
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message:
                            'Duplicate output identifier for module: <custom-name>(named: AorB)',
                    });

                const symNumberBinding = bind(numberId.named(uniqueSym)).withInstance(123);
                expect(() => {
                    const uniqueNumberModule = module.addBinding(numberBinding.named(uniqueSym));
                    // @ts-expect-error
                    uniqueNumberModule.addBinding(symNumberBinding);
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message:
                            'Duplicate output identifier for module: haywire-id(named: Symbol(abc))',
                    });

                expect(() => {
                    barModule.addBinding(
                        // @ts-expect-error
                        bind(identifier(Bar).nullable().undefinable()).withInstance({} as Bar) // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                    );
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message: 'Duplicate output identifier for module: Bar',
                    });
            });

            test('Do not allow dependencies that are not satisfied by output', () => {
                // @ts-expect-error
                const invalidModule = bazModule.addBinding(numberBinding.nullable());

                expect(() => {
                    // @ts-expect-error
                    createContainer(invalidModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                })
                    .to.throw(HaywireContainerValidationError)
                    .contains({
                        message:
                            'Providers missing for container: <custom-name>(named: AorB, nullable, undefinable) (needed by Baz), haywire-id(named: num) (only bound as haywire-id(named: num, nullable), needed by Baz)',
                    });
            });

            test('Do not allow outputs that do not satisfy outputs', () => {
                const nullableNumberModule = Module.fromBinding(numberBinding.nullable());
                // @ts-expect-error
                const invalidModule = nullableNumberModule.addBinding(bazBinding);

                expect(() => {
                    // @ts-expect-error
                    createContainer(invalidModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                })
                    .to.throw(HaywireContainerValidationError)
                    .contains({
                        message:
                            'Providers missing for container: <custom-name>(named: AorB, nullable, undefinable) (needed by Baz), haywire-id(named: num) (only bound as haywire-id(named: num, nullable), needed by Baz)',
                    });
            });
        });

        suite('mergeModule', () => {
            const module = numberModule.mergeModule(aOrBModule);
            expectTypeOf(module).toEqualTypeOf(aOrBModule.mergeModule(numberModule));

            createContainer(module);

            const withFooModule = module.mergeModule(fooModule.mergeModule(barModule));

            expect(createContainer(withFooModule)).to.be.an.instanceOf(SyncContainer);
            expectTypeOf(createContainer(withFooModule)).toHaveProperty('get');

            const withBazModule = withFooModule.mergeModule(bazModule);
            expect(createContainer(withBazModule)).to.be.an.instanceOf(Container);
            expect(createContainer(withBazModule)).to.not.be.an.instanceOf(SyncContainer);
            expectTypeOf(createContainer(withBazModule)).not.toHaveProperty('getSync');

            const dupNumBinding = bind(
                identifier<number>().nullable().undefinable().supplier().deferred()
            ).withInstance(4);

            module
                .mergeModule(createModule(dupNumBinding))
                .mergeModule(createModule(dupNumBinding.named('<name>')));

            const dependencyOnUnnamedFoo = withFooModule.mergeModule(
                createModule(
                    bind(identifier<'<val>'>())
                        .withDependencies([Foo])
                        .withProvider(() => '<val>')
                )
            );

            // @ts-expect-error
            createContainer(dependencyOnUnnamedFoo); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test

            test('Do not allow duplicate outouts', () => {
                // @ts-expect-error
                module.mergeModule(createModule(dupNumBinding.named('num')));

                expect(() => {
                    // @ts-expect-error
                    module.mergeModule(module);
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message: [
                            'Duplicate output identifier for module: <custom-name>(named: AorB)',
                            'haywire-id(named: num)',
                        ].join(', '),
                    });

                expect(() => {
                    // @ts-expect-error
                    module.mergeModule(fooModule.mergeModule(numberModule));
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message: 'Duplicate output identifier for module: haywire-id(named: num)',
                    });

                const symNumberModule = createModule(
                    bind(numberId.named(uniqueSym)).withInstance(123)
                );
                expect(() => {
                    const uniqueNumberModule = module.addBinding(numberBinding.named(uniqueSym));
                    // @ts-expect-error
                    uniqueNumberModule.mergeModule(symNumberModule);
                })
                    .to.throw(HaywireModuleValidationError)
                    .contains({
                        message:
                            'Duplicate output identifier for module: haywire-id(named: Symbol(abc))',
                    });
            });

            test('Do not allow dependencies that are not satisfied by output', () => {
                const dependsOnNamedFoo = createModule(
                    bind(identifier<'<val>'>())
                        .withDependencies([identifier(Foo).named(uniqueSym)])
                        .withProvider(() => '<val>')
                );

                // @ts-expect-error
                const invalidModule = withFooModule.mergeModule(dependsOnNamedFoo);

                expect(() => {
                    // @ts-expect-error
                    createContainer(invalidModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                })
                    .to.throw(HaywireContainerValidationError)
                    .contains({
                        message:
                            'Providers missing for container: Foo(named: Symbol(abc)) (only bound as Foo(named: Symbol(abc), nullable, undefinable), needed by haywire-id)',
                    });
            });

            test('Do not allow outputs that do not satisfy outputs', () => {
                const nullableBarModule = createModule(barBinding.undefinable());
                // @ts-expect-error
                const invalidModule = fooModule.mergeModule(nullableBarModule);

                expect(() => {
                    // @ts-expect-error
                    createContainer(invalidModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
                })
                    .to.throw(HaywireContainerValidationError)
                    .contains({
                        message:
                            'Providers missing for container: Bar(nullable) (only bound as Bar(undefinable), needed by Foo(named: Symbol(abc), nullable, undefinable))',
                    });

                const nullableAndUndefinableBarModule = createModule(
                    barBinding.nullable().undefinable()
                );
                // @ts-expect-error
                fooModule.mergeModule(nullableAndUndefinableBarModule);
            });
        });
    });

    suite('list bindings', () => {
        const numListId = identifier<number>().named('num').list();

        test('Create module with list binding', () => {
            const listModule = createModule(bind(numListId).withFactory(() => 1));
            expect(listModule).to.be.an.instanceOf(Module);
        });

        test('Multiple list bindings with same output', () => {
            const listModule = createModule(bind(numListId).withFactory(() => 1))
                .addBinding(bind(numListId).withFactory(() => 2))
                .addBinding(bind(numListId).withFactory(() => 3));

            const container = createContainer(listModule);
            expect(container).to.be.an.instanceOf(SyncContainer);
        });

        test('List bindings merge via mergeModule', () => {
            const mod1 = createModule(bind(numListId).withFactory(() => 1));
            const mod2 = createModule(bind(numListId).withFactory(() => 2));

            const merged = mod1.mergeModule(mod2);
            const container = createContainer(merged);
            expect(container).to.be.an.instanceOf(SyncContainer);
        });

        test('Merging a module whose list key is new seeds it from empty', () => {
            const otherListId = identifier<string>().named('others').list();
            const mod1 = createModule(bind(numListId).withFactory(() => 1));
            const mod2 = createModule(bind(otherListId).withFactory(() => 'a'));

            // The list key from mod2 is absent from mod1, exercising the empty-seed merge branch.
            const merged = mod1.mergeModule(mod2);
            const container = createContainer(merged);
            expect(container.get(numListId)).to.deep.equal([1]);
            expect(container.get(otherListId)).to.deep.equal(['a']);
        });

        test('Async list binding makes container async', () => {
            const listModule = createModule(bind(numListId).withFactory(() => 1)).addBinding(
                bind(numListId).withAsyncFactory(async () => 2)
            );

            const container = createContainer(listModule);
            expectTypeOf(container).toExtend<Container<any>>();
            expect(container).to.be.an.instanceOf(Container);
            expectTypeOf(container).not.toExtend<SyncContainer<any>>();
            expect(container).to.not.be.an.instanceOf(SyncContainer);
            container.check();
        });

        test('List and regular bindings coexist', () => {
            const strId = identifier<string>().named('str');

            const mod = createModule(bind(numListId).withFactory(() => 1))
                .addBinding(
                    bind(numListId)
                        .withDependencies([strId])
                        .withProvider(str => str.length)
                )
                .addBinding(bind(strId).withInstance('hello'));

            const container = createContainer(mod);
            expect(container).to.be.an.instanceOf(SyncContainer);
            container.check();
        });

        test('Dependencies not satisfied for list binding deps', () => {
            const depId = identifier<string>().named('dep');
            const listModule = createModule(
                bind(numListId)
                    .withDependencies([depId])
                    .withProvider(() => 1)
            );

            expect(() => {
                // @ts-expect-error
                createContainer(listModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
            })
                .to.throw(HaywireContainerValidationError)
                .contains({
                    message:
                        'Providers missing for container: haywire-id(named: dep) (needed by haywire-id(named: num, list))',
                });
        });

        test('List binding with nullable output that cannot satisfy dependency', () => {
            const consumeId = identifier<string>().named('consume').nullable().undefinable();

            const bindingRequiresNonNull = bind(consumeId)
                .withDependencies([numListId])
                .withProvider(() => 'consumed');
            const listModule = createModule(bind(numListId.nullable()).withFactory(() => 1));
            // @ts-expect-error
            const invalidModule = listModule.addBinding(bindingRequiresNonNull);
            expect(() => {
                // @ts-expect-error
                createContainer(invalidModule).check(); // eslint-disable-line @typescript-eslint/no-unsafe-class-instance-assignment -- Only the type error is under test
            })
                .to.throw(HaywireContainerValidationError)
                .contains({
                    message:
                        'Providers missing for container: haywire-id(named: num, list) (only bound as haywire-id(named: num, list, nullable), needed by haywire-id(named: consume, nullable, undefinable))',
                });

            const validModule = createModule(bind(numListId).withFactory(() => 1)).addBinding(
                bind(consumeId)
                    .withDependencies([numListId])
                    .withProvider(() => 'consumed')
            );
            createContainer(validModule).check();
        });

        test('The same binding instance is only included once', () => {
            const oneBinding = bind(numListId).withFactory(() => 1);
            const twoBinding = bind(numListId).withFactory(() => 2);

            const added = createModule(oneBinding).addBinding(oneBinding);
            expect(createContainer(added).get(numListId)).to.deep.equal([1]);

            const merged = createModule(oneBinding)
                .addBinding(twoBinding)
                .mergeModule(createModule(twoBinding).addBinding(oneBinding));
            expect(createContainer(merged).get(numListId)).to.have.members([1, 2]);
        });

        test('Distinct bindings with the same implementation are all included', () => {
            const shared = { shared: true };
            const sharedId = identifier<{ shared: boolean }>().named('shared').list();
            const factory = (): { shared: boolean } => shared;

            const mod = createModule(bind(sharedId).withFactory(factory)).addBinding(
                bind(sharedId).withFactory(factory)
            );

            expect(createContainer(mod).get(sharedId)).to.deep.equal([shared, shared]);
        });

        test('Dependency declared as "multi" is satisfied by list output', () => {
            const countId = identifier<number>().named('count');

            const mod = createModule(bind(numListId).withFactory(() => 1)).addBinding(
                bind(countId)
                    .withDependencies([numListId.list('multi')])
                    .withProvider(nums => nums.length)
            );

            expect(createContainer(mod).get(countId)).to.equal(1);
        });
    });

    test('toContainer requires every dependency to be bound', () => {
        const incomplete = createModule(
            bind(identifier<string>().named('needsNum'))
                .withDependencies([numberId])
                .withProvider(String)
        );
        // @ts-expect-error
        const container = incomplete.toContainer();
        expect(() => {
            container.check();
        }).to.throw(HaywireContainerValidationError);
    });

    suite('replaceBinding', () => {
        interface Database {
            query: () => string;
        }
        const dbId = identifier<Database>().named('db');
        const urlId = identifier<string>().named('url');
        const serviceId = identifier<{ db: Database }>().named('service');
        const pluginId = identifier<string>().named('plugin').list();

        const appModule = createModule(
            bind(dbId)
                .withDependencies([urlId])
                .withProvider(url => ({ query: () => url }))
        )
            .addBinding(bind(urlId).withInstance('postgres://real'))
            .addBinding(
                bind(serviceId)
                    .withDependencies([dbId])
                    .withProvider(db => ({ db }))
            )
            .addBinding(bind(pluginId).withInstance('a'))
            .addBinding(bind(pluginId).withInstance('b'));

        test('Replaces a binding', () => {
            const fake: Database = { query: () => 'fake' };
            const testModule = appModule.replaceBinding(bind(dbId).withInstance(fake));
            expectTypeOf(testModule).toEqualTypeOf<typeof appModule>();

            expect(createContainer(testModule).get(serviceId).db).to.equal(fake);
            // Original is untouched
            expect(createContainer(appModule).get(serviceId).db).to.not.equal(fake);
        });

        test('Replaces every binding of a list', () => {
            const testModule = appModule.replaceBinding(bind(pluginId).withInstance('fake'));
            expect(createContainer(testModule).get(pluginId)).to.deep.equal(['fake']);
        });

        test('Replacing with an async binding makes the module async', () => {
            const testModule = appModule.replaceBinding(
                bind(dbId)
                    .withDependencies([])
                    .withAsyncProvider(async () => ({ query: () => 'async' }))
            );
            expectTypeOf(testModule.isAsync).toEqualTypeOf<true>();
            expect(createContainer(testModule)).to.not.be.an.instanceOf(SyncContainer);
        });

        test('Requires an existing binding', () => {
            const missingId = identifier<number>().named('missing');
            expect(() => {
                // @ts-expect-error
                appModule.replaceBinding(bind(missingId).withInstance(1));
            })
                .to.throw(HaywireModuleValidationError)
                .with.property('outputIds')
                .that.deep.equals([missingId]);
            expect(() => {
                // @ts-expect-error
                appModule.replaceBinding(bind(missingId.list()).withInstance(1));
            }).to.throw(HaywireModuleValidationError);
        });

        test('Replacement must still satisfy dependents', () => {
            // `serviceId` needs a non-null database
            // @ts-expect-error
            appModule.replaceBinding(bind(dbId.nullable()).withInstance(null));
        });

        test('Replacement dependencies must be satisfied by the remaining outputs', () => {
            const laxModule = createModule(bind(urlId.nullable()).withInstance(null)).addBinding(
                bind(dbId)
                    .withDependencies([urlId.nullable()])
                    .withProvider(() => ({ query: () => 'lax' }))
            );
            // `urlId` is only provided as nullable
            laxModule.replaceBinding(
                // @ts-expect-error
                bind(dbId)
                    .withDependencies([urlId])
                    .withProvider(url => ({ query: () => url }))
            );
        });
    });
});
