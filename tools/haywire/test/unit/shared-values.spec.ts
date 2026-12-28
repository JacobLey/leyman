import { setTimeout } from 'node:timers/promises';
import { expect } from '@leyman/expect';
import {
    bind,
    createContainer,
    createModule,
    eagerRequestScope,
    eagerSingletonScope,
    HaywireNotCreatedYetError,
    HaywireProviderError,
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

        test('Keeps a value it created, none of whose deferred dependencies failed', () => {
            const created: Database[] = [];
            const otherMetricsId = metricsId.named('other');
            const container = createContainer(
                buildModule(metrics => {
                    const database = { metrics };
                    created.push(database);
                    return database;
                })
                    .addBinding(bind(metricsId).withFactory(createMetrics))
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId, otherMetricsId.deferred()])
                            .withProvider(database => ({ database }))
                    )
                    .addBinding(bind(otherMetricsId).withFactory(failOnce(createMetrics)))
            );

            expect(() => container.get(firstId)).to.throw('<ERROR>');
            expect(container.get(firstId).database).to.equal(created[0]);
        });

        test('Creates a singleton again that was given a broken value on a cycle', async () => {
            interface Member {
                readonly group: Group;
            }
            interface Group {
                readonly member: Promise<Member>;
                readonly metrics: Promise<Metrics>;
            }
            const memberId = identifier<Member>().named('member');
            const groupId = identifier<Group>().named('group');
            const container = createContainer(
                createModule(
                    bind(groupId)
                        .withDependencies([memberId.deferred(), metricsId.deferred()])
                        .withProvider((member, metrics) => ({ member, metrics }))
                )
                    .addBinding(
                        bind(memberId)
                            .withDependencies([groupId])
                            .withProvider(group => ({ group }))
                            .scoped(singletonScope)
                    )
                    .addBinding(bind(metricsId).withFactory(failOnce(createMetrics)))
            );

            // The member is complete by the time the metrics fail
            expect(() => container.get(groupId)).to.throw('<ERROR>');
            const { group } = container.get(memberId);
            expect(await group.metrics).to.deep.equal({ name: 'metrics' });
        });

        test('Keeps a value created again before that request is over', async () => {
            const serverId = identifier<{ readonly database: Promise<Database> }>().named('server');
            const slowId = metricsId.named('slow');
            const released = Promise.withResolvers<void>();
            let slowCalls = 0;
            const container = createContainer(
                createModule(
                    bind(serverId)
                        .withDependencies([databaseId.deferred(), slowId.deferred()])
                        .withProvider(database => ({ database }))
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(databaseId)
                            .withDependencies([metricsId.deferred()])
                            .withProvider(metrics => ({ metrics }))
                    )
                    .addBinding(bind(metricsId).withFactory(failOnce(createMetrics)))
                    .addBinding(
                        bind(slowId).withAsyncFactory(async () => {
                            ++slowCalls;
                            if (slowCalls === 1) {
                                await released.promise;
                            }
                            return createMetrics();
                        })
                    )
            );
            const failed = expect(container.getAsync(serverId)).to.be.rejectedWith('<ERROR>');
            await setTimeout(0);

            const server = await container.getAsync(serverId);
            released.resolve();
            await failed;
            expect(await container.getAsync(serverId)).to.equal(server);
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

        test('Fails with it when taken by a deferred dependency', async () => {
            interface Server {
                readonly repository: Promise<Repository>;
            }
            const serverId = identifier<Server>().named('server');
            const started = Promise.withResolvers<void>();
            const released = Promise.withResolvers<void>();
            const createOrFail = failOnce(createMetrics);
            const container = createContainer(
                createModule(
                    bind(serverId)
                        .withDependencies([firstId.deferred()])
                        .withProvider(repository => ({ repository }))
                        .scoped(singletonScope)
                )
                    .addBinding(
                        bind(firstId)
                            .withDependencies([databaseId])
                            .withProvider(database => ({ database }))
                    )
                    .addBinding(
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
            );
            const creating = container.getAsync(databaseId);
            await started.promise;
            const taking = container.getAsync(serverId);
            await setTimeout(0);
            released.resolve();

            await Promise.all([
                expect(creating).to.be.rejectedWith('<ERROR>'),
                expect(taking).to.be.rejectedWith('<ERROR>'),
            ]);
            const { repository } = await container.getAsync(serverId);
            const { database } = await repository;
            expect(await database.metrics).to.deep.equal({ name: 'metrics' });
        });

        test('Waits for each of its deferred dependencies', async () => {
            const slowId = metricsId.named('slow');
            const fast = Promise.withResolvers<Metrics>();
            const slow = Promise.withResolvers<Metrics>();
            const container = createContainer(
                createModule(
                    bind(databaseId)
                        .withDependencies([metricsId.deferred(), slowId.deferred()])
                        .withProvider(metrics => ({ metrics }))
                        .scoped(singletonScope)
                )
                    .addBinding(bind(metricsId).withAsyncFactory(async () => fast.promise))
                    .addBinding(bind(slowId).withAsyncFactory(async () => slow.promise))
            );
            const creating = container.getAsync(databaseId);
            await setTimeout(0);
            const taking = container.getAsync(databaseId);
            await setTimeout(0);

            fast.resolve(createMetrics());
            await setTimeout(0);
            slow.reject(new Error('<ERROR>'));
            await Promise.all([
                expect(creating).to.be.rejectedWith('<ERROR>'),
                expect(taking).to.be.rejectedWith('<ERROR>'),
            ]);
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

    test('In the request of a sync supplier, along with values that are there', async () => {
        interface Settings {
            readonly theme: string;
        }
        interface Dashboard {
            readonly settings: Settings;
            readonly sessions: readonly Session[];
        }
        const settingsId = identifier<Settings>().named('settings');
        const sessionsId = sessionId.list();
        const dashboardId = identifier<Dashboard>().named('dashboard');
        const supplyDashboardId = identifier<() => Promise<Dashboard>>().named('supplyDashboard');
        const rootId = identifier<() => Promise<Dashboard>>().named('root');
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([supplyDashboardId.supplier()])
                    .withProvider(supplier => supplier())
            )
                .addBinding(
                    bind(supplyDashboardId)
                        .withDependencies([
                            dashboardId.supplier({ sync: false, propagateScope: true }),
                        ])
                        .withProvider(supplyDashboard => supplyDashboard)
                )
                .addBinding(
                    bind(dashboardId)
                        .withDependencies([settingsId, sessionsId])
                        .withProvider((settings, sessions) => ({ settings, sessions }))
                        .scoped(eagerRequestScope)
                )
                .addBinding(bind(settingsId).withInstance({ theme: '<theme>' }))
                .addBinding(bind(sessionsId).withInstance({ user: '<first>' }))
                .addBinding(
                    bind(sessionsId)
                        .withAsyncFactory(async () => ({ user: '<second>' }))
                        .scoped(eagerRequestScope)
                )
        );

        const supplyDashboard = await container.getAsync(rootId);
        expect(await supplyDashboard()).to.deep.equal({
            settings: { theme: '<theme>' },
            sessions: [{ user: '<first>' }, { user: '<second>' }],
        });
    });

    test('Not by a supplier that continues a request without needing it', async () => {
        const supplySessionId = identifier<() => Promise<Session>>().named('supplySession');
        const middleId = identifier<() => Promise<() => Promise<Session>>>().named('middle');
        const rootId = identifier<() => Promise<() => Promise<Session>>>().named('root');
        let created = 0;
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([middleId.supplier()])
                    .withProvider(supplier => supplier())
            )
                .addBinding(
                    bind(middleId)
                        .withDependencies([
                            supplySessionId.supplier({ sync: false, propagateScope: true }),
                        ])
                        .withProvider(supplier => supplier)
                )
                .addBinding(
                    bind(supplySessionId)
                        .withDependencies([
                            sessionId.supplier({ sync: false, propagateScope: true }),
                        ])
                        .withProvider(supplySession => supplySession)
                )
                .addBinding(
                    bind(sessionId)
                        .withAsyncFactory(async () => {
                            ++created;
                            return { user: '<user>' };
                        })
                        .scoped(eagerRequestScope)
                )
        );

        const supplySupplier = await container.getAsync(rootId);
        const supplySession = await supplySupplier();
        expect(created).to.equal(0);
        expect(await supplySession()).to.deep.equal({ user: '<user>' });
        expect(created).to.equal(1);
    });

    test('Late in the request of a sync supplier, once, with isolated values of its own', async () => {
        interface Stamp {
            readonly name: 'stamp';
        }
        interface Stamped {
            readonly stamp: Stamp;
        }
        const stampId = identifier<Stamp>().named('stamp');
        const lateId = identifier<Stamped>().named('late');
        interface Report {
            readonly getLate: () => Promise<Stamped>;
            readonly stamp: Stamp;
        }
        const reportId = identifier<Report>().named('report');
        const rootId = identifier<() => Report>().named('root');
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([reportId.supplier()])
                    .withProvider(createReport => createReport)
            )
                .addBinding(
                    bind(reportId)
                        .withDependencies([
                            stampId,
                            lateId.supplier({ sync: false, propagateScope: true }),
                        ])
                        .withProvider((stamp, getLate) => ({ stamp, getLate }))
                )
                .addBinding(
                    bind(lateId)
                        .withDependencies([stampId])
                        .withAsyncProvider(async stamp => ({ stamp }))
                        .scoped(eagerRequestScope)
                )
                .addBinding(
                    bind(stampId)
                        .withFactory(() => ({ name: 'stamp' }))
                        .scoped(isolatedRequestScope)
                )
        );
        container.check();

        const createReport = await container.getAsync(rootId);
        const { stamp, getLate } = createReport();
        const late = await getLate();
        expect(await getLate()).to.equal(late);
        expect(late.stamp).to.not.equal(stamp);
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
                'Sync supplier called before the value it needs was created: haywire-id(named: session) (requested via haywire-id(named: page) -> haywire-id(named: session, supplier(sync, propagating)))'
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

// Created again, it would call the supplier again, and so on without end
suite('A value whose provider calls a supplier that leads back to it', () => {
    interface Plugin {
        readonly host: Promise<Host>;
    }
    interface Host {
        readonly plugin: Plugin | Promise<Plugin>;
    }
    const pluginId = identifier<Plugin>().named('plugin');
    const hostId = identifier<Host>().named('host');

    // Starts at once, while a supplier with a request of its own first waits for that request's eager values
    const continued = { sync: false, propagateScope: true } as const;

    for (const scope of [
        singletonScope,
        eagerSingletonScope,
        requestScope,
        eagerRequestScope,
    ] as const) {
        suite(scope.description!, () => {
            const pluginBinding = bind(pluginId)
                .withDependencies([hostId.deferred()])
                .withProvider(host => ({ host }));

            test('Fails for a sync supplier, which has nothing to return', () => {
                const container = createContainer(
                    createModule(pluginBinding).addBinding(
                        bind(hostId)
                            .withDependencies([
                                pluginId.supplier({ sync: true, propagateScope: true }),
                            ])
                            .withProvider(getPlugin => ({ plugin: getPlugin() }))
                            .scoped(scope)
                    )
                );
                container.check();

                expect(() => container.get(hostId)).to.throw(
                    HaywireNotCreatedYetError,
                    'Sync supplier called before the value it needs was created: haywire-id(named: host)'
                );
            });

            test('Is given to an async supplier once its provider returns', async () => {
                const container = createContainer(
                    createModule(pluginBinding).addBinding(
                        bind(hostId)
                            .withDependencies([pluginId.supplier(continued)])
                            .withProvider(getPlugin => ({ plugin: getPlugin() }))
                            .scoped(scope)
                    )
                );
                container.check();

                const host = container.get(hostId);
                const plugin = await host.plugin;
                expect((await plugin.host) === host).to.equal(true);
            });
        });
    }

    test('Is given to what the supplied value defers', async () => {
        interface Extension {
            readonly menu: Promise<Menu>;
        }
        interface Menu {
            readonly root: Root;
        }
        interface Root {
            readonly extension: Promise<Extension>;
        }
        const extensionId = identifier<Extension>().named('extension');
        const menuId = identifier<Menu>().named('menu');
        const rootId = identifier<Root>().named('root');
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([extensionId.supplier(continued)])
                    .withProvider(getExtension => ({ extension: getExtension() }))
                    .scoped(singletonScope)
            )
                .addBinding(
                    bind(extensionId)
                        .withDependencies([menuId.deferred()])
                        .withProvider(menu => ({ menu }))
                )
                .addBinding(
                    bind(menuId)
                        .withDependencies([rootId])
                        .withProvider(root => ({ root }))
                )
        );
        container.check();

        const root = container.get(rootId);
        const extension = await root.extension;
        const menu = await extension.menu;
        expect(menu.root === root).to.equal(true);
    });

    test('Is created once, when the provider of its dependency makes that call', async () => {
        const settingsId = identifier<{ readonly plugin: Promise<Plugin> }>().named('settings');
        const container = createContainer(
            createModule(
                bind(hostId)
                    .withDependencies([settingsId])
                    .withProvider(({ plugin }) => ({ plugin }))
                    .scoped(singletonScope)
            )
                .addBinding(
                    bind(settingsId)
                        .withDependencies([pluginId.supplier(continued)])
                        .withProvider(getPlugin => ({ plugin: getPlugin() }))
                )
                .addBinding(
                    bind(pluginId)
                        .withDependencies([hostId.deferred()])
                        .withProvider(host => ({ host }))
                )
        );
        container.check();

        const host = container.get(hostId);
        const { host: found } = await host.plugin;
        expect((await found) === host).to.equal(true);
    });

    // Created again for the supplier, it would call the supplier and fail again, and so on without end
    for (const { name, propagateScope } of [
        { name: 'that continues its request', propagateScope: true },
        { name: 'with a request of its own', propagateScope: false },
    ]) {
        test(`Fails an async supplier ${name} when its provider fails`, async () => {
            const plugins: Promise<Plugin>[] = [];
            const container = createContainer(
                createModule(
                    bind(hostId)
                        .withDependencies([pluginId.supplier({ sync: false, propagateScope })])
                        .withProvider((getPlugin): Host => {
                            plugins.push(getPlugin());
                            throw new Error('<ERROR>');
                        })
                        .scoped(singletonScope)
                ).addBinding(
                    bind(pluginId)
                        .withDependencies([hostId.deferred()])
                        .withProvider(host => ({ host }))
                )
            );
            container.check();

            expect(() => container.get(hostId)).to.throw(HaywireProviderError);
            await expect(plugins[0]).to.be.rejectedWith(HaywireProviderError, '<ERROR>');
            expect(plugins).to.have.length(1);
        });
    }

    test('Fails an async supplier that needs it after its async provider failed', async () => {
        const createHost = failOnce((plugin: Promise<Plugin>): Host => ({ plugin }));
        const plugins: Promise<Plugin>[] = [];
        const released = Promise.withResolvers<void>();
        const container = createContainer(
            createModule(
                bind(hostId)
                    .withDependencies([pluginId.supplier('async')])
                    .withAsyncProvider(async getPlugin => {
                        const plugin = getPlugin();
                        plugins.push(plugin);
                        return createHost(plugin);
                    })
                    .scoped(singletonScope)
            ).addBinding(
                bind(pluginId)
                    .withDependencies([hostId.deferred()])
                    .withAsyncProvider(async host => {
                        await released.promise;
                        return { host };
                    })
            )
        );
        container.check();

        await expect(container.getAsync(hostId)).to.be.rejectedWith(HaywireProviderError);
        released.resolve();
        await expect(plugins[0]).to.be.rejectedWith(HaywireProviderError, '<ERROR>');
    });

    test('Leaves alone an async supplier that does not need it when its provider fails', async () => {
        const supplied: Promise<Metrics>[] = [];
        const container = createContainer(
            createModule(
                bind(hostId)
                    .withDependencies([metricsId.supplier(continued)])
                    .withProvider((getMetrics): Host => {
                        supplied.push(getMetrics());
                        throw new Error('<ERROR>');
                    })
            ).addBinding(bind(metricsId).withFactory(createMetrics))
        );

        expect(() => container.get(hostId)).to.throw(HaywireProviderError);
        expect(await supplied[0]).to.deep.equal({ name: 'metrics' });
    });

    test('Is created again by a later call, once its provider failed', async () => {
        const createHost = failOnce(() => ({ plugin: { host: new Promise<Host>(() => {}) } }));
        const suppliers: (() => Promise<Plugin>)[] = [];
        const container = createContainer(
            createModule(
                bind(hostId)
                    .withDependencies([pluginId.supplier('async')])
                    .withProvider(getPlugin => {
                        suppliers.push(getPlugin);
                        return createHost();
                    })
                    .scoped(singletonScope)
            ).addBinding(
                bind(pluginId)
                    .withDependencies([hostId.deferred()])
                    .withProvider(host => ({ host }))
            )
        );
        expect(() => container.get(hostId)).to.throw(HaywireProviderError);

        const plugin = await suppliers[0]!();
        expect((await plugin.host) === container.get(hostId)).to.equal(true);
    });
});

suite('A transient value on a cycle', () => {
    interface Node {
        readonly next: Promise<Session>;
    }
    interface Session {
        readonly node: Node;
    }
    const nodeId = identifier<Node>().named('node');
    const rootId = identifier<{ readonly node: Node; readonly other: Session }>().named('root');
    const sessionId = identifier<Session>().named('session');

    test('Is given to what it leads to, and to nothing else', async () => {
        const container = createContainer(
            createModule(
                bind(rootId)
                    .withDependencies([nodeId, sessionId])
                    .withProvider((node, other) => ({ node, other }))
            )
                .addBinding(
                    bind(nodeId)
                        .withDependencies([sessionId.deferred()])
                        .withProvider(next => ({ next }))
                )
                .addBinding(
                    bind(sessionId)
                        .withDependencies([nodeId])
                        .withProvider(node => ({ node }))
                )
        );
        const { node, other } = container.get(rootId);

        const session = await node.next;
        expect(session.node === node).to.equal(true);
        expect(other.node === node).to.equal(false);
    });
});
