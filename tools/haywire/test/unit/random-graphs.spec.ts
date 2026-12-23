import { expect } from '@leyman/expect';
import { HaywireError } from 'haywire';
import { suite, test } from 'mocha-chain';
import {
    brokenSharing,
    disposedTooEarly,
    forEachGraph,
    GraphModel,
    ValueDescriber,
} from '#test/helpers/random-graphs.js';

// Scopes, deferred dependencies, suppliers and async providers each have simple rules. What goes wrong is how they
// combine, so these tests build containers from random graphs of all of them, from fixed seeds.
suite('Random graphs', () => {
    for (const { name, isSync, refused } of [
        { name: 'A sync container', isSync: true, refused: 0 },
        // A sync supplier of an async value
        { name: 'An async container', isSync: false, refused: 22 },
    ]) {
        test(`${name} creates what the model does`, async () => {
            const seeds = 100;
            const accepted = await forEachGraph(
                { seeds, isSync, isCyclic: false, canFail: false, canSupply: false },
                async (graph, built) => {
                    const model = new GraphModel(graph, { isSync });
                    const actual = new ValueDescriber(graph, 6);
                    const expected = new ValueDescriber(graph, 6);
                    for (const node of [0, 1, 0]) {
                        const description = await actual.describe(await built.get(node), node);
                        expect(description).to.equal(
                            await expected.describe(model.get(node), node)
                        );
                    }
                }
            );
            expect(accepted).to.equal(seeds - refused);
        });
    }

    for (const { name, isSync, canSupply, seeds } of [
        { name: 'sync', isSync: true, canSupply: false, seeds: 400 },
        { name: 'async', isSync: false, canSupply: false, seeds: 400 },
        // One graph in 200 to 400 has a value created while its provider runs: enough seeds for a few of them
        {
            name: 'sync, with providers that call suppliers',
            isSync: true,
            canSupply: true,
            seeds: 1000,
        },
        {
            name: 'async, with providers that call suppliers',
            isSync: false,
            canSupply: true,
            seeds: 1000,
        },
    ]) {
        test(`Concurrent requests through cycles share what their scopes say: ${name}`, async () => {
            const accepted = await forEachGraph(
                { isCyclic: true, canFail: false, seeds, isSync, canSupply },
                async (graph, built) => {
                    const { values, errors } = await built.getAllWithRetries();
                    errors.push(...(await built.finishSupplying()));
                    expect(errors).to.deep.equal([]);
                    for (const [node, value] of values.entries()) {
                        expect(await brokenSharing(graph, value, node)).to.deep.equal([]);
                    }

                    const bindings = built.singletons.map(({ binding }) => binding);
                    expect(new Set(bindings)).to.have.length(bindings.length);
                }
            );
            expect(accepted).to.be.greaterThan(30);
        });
    }

    for (const { name, isSync, isCyclic, seeds } of [
        { name: 'sync, without cycles', isSync: true, isCyclic: false, seeds: 100 },
        { name: 'sync, with cycles', isSync: true, isCyclic: true, seeds: 400 },
        { name: 'async, without cycles', isSync: false, isCyclic: false, seeds: 100 },
        { name: 'async, with cycles', isSync: false, isCyclic: true, seeds: 400 },
    ]) {
        test(`Failed providers leave nothing broken behind: ${name}`, async () => {
            const accepted = await forEachGraph(
                { seeds, isSync, isCyclic, canFail: true, canSupply: true },
                async (graph, built) => {
                    const { values, errors } = await built.getAllWithRetries();
                    errors.push(...(await built.finishSupplying()));
                    for (const error of errors) {
                        expect(error).to.be.an.instanceOf(HaywireError);
                    }
                    const describer = new ValueDescriber(graph, 0);
                    for (const [node, value] of values.entries()) {
                        await describer.describe(value, node);
                    }
                    for (const [node, value] of values.entries()) {
                        expect(await brokenSharing(graph, value, node)).to.deep.equal([]);
                    }

                    await built.dispose();
                    expect(new Set(built.disposed)).to.have.length(built.disposed.length);
                    expect(built.disposed).to.have.members(built.singletons);
                    expect(disposedTooEarly(graph, built.disposed)).to.deep.equal([]);
                }
            );
            expect(accepted).to.be.greaterThan(30);
        });
    }
});
