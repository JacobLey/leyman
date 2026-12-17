import { expect } from '@leyman/expect';
import { suite } from 'mocha-chain';
import { countQueries, listers, markdownTable, measure } from '#test/bench/measure.js';
import { withDatabase } from '#test/helpers/database.js';
import { principals } from '#test/helpers/principals.js';
import { NOW, users } from '#test/helpers/seed.js';

suite('Bench', () => {
    const withData = withDatabase();

    withData.test(
        'Pages the same documents with every lister, each page counted',
        async ({ pool }) => {
            const queries = countQueries(pool);
            const names = listers(pool).map(lister => lister.name);
            const measurements = await measure({
                listers: listers(pool),
                personas: { cy: users.cy, gus: users.gus },
                now: NOW,
                iterations: 1,
                limit: 2,
                maxFetches: 20,
                maxPages: 3,
                queries,
            });

            const visible = (label: string): readonly number[] =>
                principals.find(principal => principal.label === label)!.visibleIds;
            // Later ids are newer, so newest first is the ids from the last
            const inOrder = (lister: string, ids: readonly number[]): readonly number[] =>
                lister.endsWith('newest first') ? ids.toReversed() : ids;
            expect(
                measurements.map(({ persona, lister, pages, rows, ids }) => ({
                    persona,
                    lister,
                    pages,
                    rows,
                    ids,
                }))
            ).to.deep.equal([
                ...names.map(lister => ({
                    lister,
                    persona: 'cy',
                    pages: 2,
                    rows: 2,
                    ids: inOrder(lister, visible('cy')),
                })),
                ...names.map(lister => ({
                    lister,
                    persona: 'gus',
                    pages: 3,
                    rows: 6,
                    ids: inOrder(lister, visible('gus')).slice(0, 6),
                })),
            ]);
            expect(measurements.every(({ queriesPerPage }) => queriesPerPage > 0)).to.equal(true);
            expect(markdownTable(measurements).split('\n')).to.have.length(2 + 10);
        }
    );
});
