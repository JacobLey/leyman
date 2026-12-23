import { setTimeout } from 'node:timers/promises';
import { expect } from '@leyman/expect';
import {
    bind,
    createContainer,
    createModule,
    eagerRequestScope,
    eagerSingletonScope,
    HaywireNotCreatedYetError,
    identifier,
    isolatedRequestScope,
    requestScope,
    singletonScope,
    transientScope,
} from 'haywire';
import { suite, test } from 'mocha-chain';

interface Metrics {
    readonly name: 'metrics';
}
interface Database {
    readonly metrics: Promise<Metrics>;
}
interface Repository {
    readonly database: Database;
}
interface App {
    readonly first: Repository;
    readonly second: Repository;
}

const metricsId = identifier<Metrics>().named('metrics');
const databaseId = identifier<Database>().named('database');
const firstId = identifier<Repository>().named('first');
const secondId = identifier<Repository>().named('second');
const appId = identifier<App>().named('app');

const createMetrics = (): Metrics => ({ name: 'metrics' });

/**
 * A provider that fails the first time, as a service that is down for a moment would.
 *
 * @param create - what it returns from then on
 * @returns provider
 */
const failOnce = <Params extends unknown[], T>(create: (...params: Params) => T) => {
    let hasFailed = false;
    return (...params: Params): T => {
        if (!hasFailed) {
            hasFailed = true;
            throw new Error('<ERROR>');
        }
        return create(...params);
    };
};

suite('A value with a deferred dependency, shared', () => {
    suite('By two dependents in one request', () => {
        for (const scope of [
            singletonScope,
            eagerSingletonScope,
            requestScope,
            eagerRequestScope,
        ] as const) {
            test(scope.description!, async () => {
                const container = createContainer(
                    createModule(
                        bind(appId)
                            .withDependencies([firstId, secondId])
                            .withProvider((first, second) => ({ first, second }))
                    )
                        .addBinding(
                            bind(firstId)
                                .withDependencies([databaseId])
                                .withProvider(database => ({ database }))
                        )
                        .addBinding(
                            bind(secondId)
                                .withDependencies([databaseId])
                                .withProvider(database => ({ database }))
                        )
                        .addBinding(
                            bind(databaseId)
                                .withDependencies([metricsId.deferred()])
                                .withAsyncProvider(async metrics => ({ metrics }))
                                .scoped(scope)
                        )
                        .addBinding(bind(metricsId).withFactory(createMetrics))
                );
                container.check();

                const app = await container.getAsync(appId);
                expect(app.first.database).to.equal(app.second.database);
                expect(await app.first.database.metrics).to.deep.equal({ name: 'metrics' });
            });
        }
    });

    test('By concurrent requests for singletons that defer each other', async () => {
        interface Side {
            readonly other: Promise<Side>;
        }
        const leftId = identifier<Side>().named('left');
        const rightId = identifier<Side>().named('right');
        const container = createContainer(
            createModule(
                bind(leftId)
                    .withDependencies([rightId.deferred()])
                    .withAsyncProvider(async other => ({ other }))
                    .scoped(singletonScope)
            ).addBinding(
                bind(rightId)
                    .withDependencies([leftId.deferred()])
                    .withAsyncProvider(async other => ({ other }))
                    .scoped(singletonScope)
            )
        );

        const [left, right] = await Promise.all([
            container.getAsync(leftId),
            container.getAsync(rightId),
        ]);
        expect(await left.other).to.equal(right);
        expect(await right.other).to.equal(left);
    });

    suite('With a request that fails', () => {
        const buildModule = (createDatabase: (metrics: Promise<Metrics>) => Database) =>
            createModule(
                bind(databaseId)
                    .withDependencies([metricsId.deferred()])
                    .withProvider(createDatabase)
                    .scoped(singletonScope)
            );

        test('Above the value, in a sync container', async () => {
            const given: Promise<Metrics>[] = [];
            const container = createContainer(
                buildModule(metrics => {
                    given.push(metrics);
                    return { metrics };
                })
                    .addBinding(bind(metricsId).withFactory(createMetrics))
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId])
                            .withProvider(failOnce(database => ({ database })))
                    )
            );

            expect(() => container.get(firstId)).to.throw('<ERROR>');
            await expect(given[0]).to.be.rejectedWith('<ERROR>');

            const { database } = container.get(firstId);
            expect(await database.metrics).to.deep.equal({ name: 'metrics' });
        });

        test('Above the value, in an async container', async () => {
            const given: Promise<Metrics>[] = [];
            const container = createContainer(
                buildModule(metrics => {
                    given.push(metrics);
                    return { metrics };
                })
                    .addBinding(bind(metricsId).withAsyncFactory(async () => createMetrics()))
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId])
                            .withProvider(failOnce(database => ({ database })))
                    )
            );

            await expect(container.getAsync(firstId)).to.be.rejectedWith('<ERROR>');
            await expect(given[0]).to.be.rejectedWith('<ERROR>');

            const { database } = await container.getAsync(firstId);
            expect(await database.metrics).to.deep.equal({ name: 'metrics' });
        });

        for (const scope of [transientScope, singletonScope] as const) {
            const repositoryIds = [firstId, secondId] as const;

            test(`Below the value, which a singleton takes through a ${scope.description!} binding in a sync container`, async () => {
                const container = createContainer(
                    buildModule(metrics => ({ metrics }))
                        .addBinding(bind(metricsId).withFactory(failOnce(createMetrics)))
                        .addBinding(
                            bind(repositoryIds[0])
                                .withDependencies([databaseId])
                                .withProvider(database => ({ database }))
                                .scoped(scope)
                        )
                        .addBinding(
                            bind(repositoryIds[1])
                                .withDependencies([repositoryIds[0]])
                                .withProvider(({ database }) => ({ database }))
                                .scoped(singletonScope)
                        )
                );

                expect(() => container.get(secondId)).to.throw('<ERROR>');
                const { database } = container.get(secondId);
                expect(await database.metrics).to.deep.equal({ name: 'metrics' });
            });

            test(`Below the value, which a singleton takes through a ${scope.description!} binding in an async container`, async () => {
                const createOrFail = failOnce(createMetrics);
                const container = createContainer(
                    buildModule(metrics => ({ metrics }))
                        .addBinding(bind(metricsId).withAsyncFactory(async () => createOrFail()))
                        .addBinding(
                            bind(repositoryIds[0])
                                .withDependencies([databaseId])
                                .withProvider(database => ({ database }))
                                .scoped(scope)
                        )
                        .addBinding(
                            bind(repositoryIds[1])
                                .withDependencies([repositoryIds[0]])
                                .withProvider(({ database }) => ({ database }))
                                .scoped(singletonScope)
                        )
                );

                await expect(container.getAsync(secondId)).to.be.rejectedWith('<ERROR>');
                const { database } = await container.getAsync(secondId);
                expect(await database.metrics).to.deep.equal({ name: 'metrics' });
            });
        }

        test('Keeps a value none of whose deferred dependencies failed', () => {
            const createDatabase = (metrics: Promise<Metrics>): Database => ({ metrics });
            const otherMetricsId = metricsId.named('other');
            const container = createContainer(
                buildModule(createDatabase)
                    .addBinding(bind(metricsId).withFactory(createMetrics))
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId, otherMetricsId.deferred()])
                            .withProvider(database => ({ database }))
                    )
                    .addBinding(bind(otherMetricsId).withFactory(failOnce(createMetrics)))
            );

            const database = container.get(databaseId);
            expect(() => container.get(firstId)).to.throw('<ERROR>');
            expect(container.get(firstId).database).to.equal(database);
        });
    });

    suite('With a request that takes it while its deferred dependency is created', () => {
        /**
         * A container whose metrics wait for the test, and fail the first time.
         *
         * @returns container, and what the test controls it with
         */
        const setup = () => {
            const started = Promise.withResolvers<void>();
            const released = Promise.withResolvers<void>();
            const createOrFail = failOnce(createMetrics);
            const supplierId = identifier<() => Promise<Database>>().named('supplier');
            const container = createContainer(
                createModule(
                    bind(databaseId)
                        .withDependencies([metricsId.deferred()])
                        .withProvider(metrics => ({ metrics }))
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(metricsId).withAsyncFactory(async () => {
                            started.resolve();
                            await released.promise;
                            return createOrFail();
                        })
                    )
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId])
                            .withAsyncProvider(async database => ({ database }))
                            .scoped(singletonScope)
                    )
                    .addBinding(
                        bind(supplierId)
                            .withDependencies([databaseId.supplier('async')])
                            .withProvider(supplier => supplier)
                    )
            );
            return { container, started, released, supplierId };
        };

        test('Fails with it from the container, along with a singleton made from it', async () => {
            const { container, started, released } = setup();
            const creating = container.getAsync(databaseId);
            await started.promise;
            const taking = container.getAsync(firstId);
            await setTimeout(0);
            released.resolve();

            await Promise.all([
                expect(creating).to.be.rejectedWith('<ERROR>'),
                expect(taking).to.be.rejectedWith('<ERROR>'),
            ]);
            const { database } = await container.getAsync(firstId);
            expect(database).to.equal(await container.getAsync(databaseId));
            expect(await database.metrics).to.deep.equal({ name: 'metrics' });
        });

        test('Is not kept waiting by a supplier, so its promise may still reject', async () => {
            const { container, started, released, supplierId } = setup();
            const supply = await container.getAsync(supplierId);
            const creating = container.getAsync(databaseId);
            await started.promise;

            const database = await supply();
            released.resolve();

            await Promise.all([
                expect(creating).to.be.rejectedWith('<ERROR>'),
                expect(database.metrics).to.be.rejectedWith('<ERROR>'),
            ]);
        });

        test('Fails when the deferred dependency already has', async () => {
            const slowId = identifier<Repository>().named('slow');
            const container = createContainer(
                createModule(
                    bind(databaseId)
                        .withDependencies([metricsId.deferred()])
                        .withProvider(metrics => ({ metrics }))
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(metricsId).withAsyncFactory(async () => {
                            throw new Error('<ERROR>');
                        })
                    )
                    .addBinding(
                        bind(slowId)
                            .withDependencies([databaseId])
                            .withAsyncProvider(async database => {
                                await setTimeout(1);
                                return { database };
                            })
                            .scoped(singletonScope)
                    )
            );

            // The first fails while the provider of the others' singleton still runs
            await Promise.all([
                expect(container.getAsync(databaseId)).to.be.rejectedWith('<ERROR>'),
                expect(container.getAsync(slowId)).to.be.rejectedWith('<ERROR>'),
                expect(container.getAsync(slowId)).to.be.rejectedWith('<ERROR>'),
            ]);
        });
    });
});

suite('An async eager value taken before it is created', () => {
    interface Session {
        readonly user: string;
    }
    interface Page {
        readonly session: Promise<Session> | Session;
    }
    const sessionId = identifier<Session>().named('session');
    const pageId = identifier<Page>().named('page');

    for (const scope of [eagerSingletonScope, eagerRequestScope] as const) {
        test(`Deferred by an ${scope.description!} binding, in either order`, async () => {
            const page = bind(pageId)
                .withDependencies([sessionId.deferred()])
                .withProvider(session => ({ session }))
                .scoped(scope);
            const session = bind(sessionId)
                .withAsyncFactory(async () => ({ user: '<user>' }))
                .scoped(scope);

            for (const module of [
                createModule(page).addBinding(session),
                createModule(session).addBinding(page),
            ]) {
                const { session: deferred } = await createContainer(module).getAsync(pageId);
                expect(await deferred).to.deep.equal({ user: '<user>' });
            }
        });
    }

    test('By an async supplier that continues a request without it', async () => {
        const supplyPageId = identifier<() => Promise<Page>>().named('supplyPage');
        const rootId = identifier<() => Promise<() => Promise<Page>>>().named('root');
        const container = createContainer(
            createModule(
                bind(supplyPageId)
                    .withDependencies([pageId.supplier({ sync: false, propagateScope: true })])
                    .withProvider(supplyPage => supplyPage)
                    .scoped(isolatedRequestScope)
            )
                .addBinding(
                    bind(rootId)
                        .withDependencies([
                            supplyPageId.supplier({ sync: false, propagateScope: true }),
                        ])
                        .withProvider(supplier => supplier)
                )
                .addBinding(
                    bind(pageId)
                        .withDependencies([sessionId])
                        .withProvider(session => ({ session }))
                )
                .addBinding(
                    bind(sessionId)
                        .withAsyncFactory(async () => ({ user: '<user>' }))
                        .scoped(eagerRequestScope)
                )
        );

        const supplySupplier = await container.getAsync(rootId);
        const supplyPage = await supplySupplier();
        expect(await supplyPage()).to.deep.equal({ session: { user: '<user>' } });
    });

    test('In the request of a sync supplier, that only an async supplier reaches', async () => {
        const supplyPageId = identifier<() => Promise<Page>>().named('supplyPage');
        const rootId = identifier<() => Promise<Page>>().named('root');
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([supplyPageId.supplier()])
                    .withProvider(supplier => supplier())
            )
                .addBinding(
                    bind(supplyPageId)
                        .withDependencies([pageId.supplier({ sync: false, propagateScope: true })])
                        .withProvider(supplyPage => supplyPage)
                )
                .addBinding(
                    bind(pageId)
                        .withDependencies([sessionId])
                        .withProvider(session => ({ session }))
                )
                .addBinding(
                    bind(sessionId)
                        .withAsyncFactory(async () => ({ user: '<user>' }))
                        .scoped(eagerRequestScope)
                )
        );

        const supplyPage = await container.getAsync(rootId);
        expect(await supplyPage()).to.deep.equal({ session: { user: '<user>' } });
    });

    suite('By a sync supplier called in a provider', () => {
        test('That creates the value first', async () => {
            const container = createContainer(
                createModule(
                    bind(pageId)
                        .withDependencies([
                            sessionId.supplier({ sync: true, propagateScope: true }),
                        ])
                        .withProvider(supplySession => ({ session: supplySession() }))
                        .scoped(eagerRequestScope)
                ).addBinding(
                    bind(sessionId)
                        .withDependencies([pageId.deferred()])
                        .withAsyncProvider(async () => ({ user: '<user>' }))
                        .scoped(eagerRequestScope)
                )
            );

            expect(await container.getAsync(pageId)).to.deep.equal({ session: { user: '<user>' } });
            // Here it is the page that is created first
            await expect(container.getAsync(sessionId)).to.be.rejectedWith(
                HaywireNotCreatedYetError,
                'Sync supplier called before the async value it needs was created: haywire-id(named: session) (requested via haywire-id(named: page) -> haywire-id(named: session, supplier(sync, propagating)))'
            );
        });

        test('While the value is being created', async () => {
            const rootId = identifier<{ page: Promise<Page> }>().named('root');
            const session = Promise.withResolvers<Session>();
            const container = createContainer(
                createModule(
                    bind(rootId)
                        .withDependencies([pageId.deferred()])
                        .withProvider(page => ({ page }))
                        .scoped(eagerSingletonScope)
                )
                    .addBinding(
                        bind(pageId)
                            .withDependencies([sessionId.supplier()])
                            .withProvider(supplySession => ({ session: supplySession() }))
                    )
                    .addBinding(
                        bind(sessionId)
                            .withAsyncFactory(async () => session.promise)
                            .scoped(eagerSingletonScope)
                    )
            );

            const preloading = container.preloadAsync();
            await setTimeout(0);
            session.resolve({ user: '<user>' });
            await expect(preloading).to.be.rejectedWith(HaywireNotCreatedYetError);
        });
    });
});
