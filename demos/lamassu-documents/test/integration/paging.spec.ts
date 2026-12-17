import type { DocumentsData } from '@leyman/demo-lamassu-documents';
import { createCursorSeal, documentsPolicy, newestFirst } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { createGate } from 'lamassu';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { principals } from '#test/helpers/principals.js';
import { NOW, users } from '#test/helpers/seed.js';

type Principal = (typeof principals)[number]['principal'];

// The app's own secret: in the app, from its secret store, never from the code
const cursor = createCursorSeal(Uint8Array.from({ length: 32 }, () => 1));

/**
 * Lists every document a principal may see through `gate.page`, two at a time, one fetch per page.
 *
 * @param data - the data module
 * @param principal - who is listing
 * @param isNewestFirst - lists newest first, rather than in key order
 * @returns each page's document ids
 */
const walk = async (
    data: DocumentsData,
    principal: Principal,
    isNewestFirst = false
): Promise<number[][]> => {
    const gate = createGate(documentsPolicy, {
        principal,
        now: NOW,
        audit: () => {},
        sources: data.sources,
    });
    const pages: number[][] = [];
    let after: string | null = null;
    do {
        // Typed here, since `after` is read in the call: TypeScript can't infer a type that depends on itself
        const {
            visible,
            nextCursor,
        }: {
            readonly visible: readonly { readonly id: number }[];
            readonly nextCursor: string | null;
        } = await (isNewestFirst
            ? gate.page('document', {
                  after,
                  cursor,
                  views: ['envelope'],
                  order: newestFirst,
                  fetch: data.fetchNewest,
                  limit: 2,
                  maxFetches: 1,
              })
            : gate.page('document', {
                  after,
                  cursor,
                  views: ['envelope'],
                  fetch: data.fetchDocuments,
                  limit: 2,
                  maxFetches: 1,
              }));
        pages.push(visible.map(row => row.id));
        after = nextCursor;
    } while (after !== null);
    return pages;
};

suite('Paging', () => {
    const withData = withDatabase();

    for (const { label, principal, visibleIds } of principals) {
        withData.test(
            `Lists the same pages of documents for ${label} from both data modules`,
            async ({ modules }) => {
                const pages = await walk(modules.pg, principal);
                expect(await walk(modules.drizzle, principal)).to.deep.equal(pages);
                // An exact scope fetches only visible rows, so every page but the last is full
                expect(pages.flat()).to.deep.equal(visibleIds);
                expect(pages.slice(0, -1).every(page => page.length === 2)).to.equal(true);
            }
        );

        withData.test(
            `Lists the same pages of documents for ${label} newest first from both data modules`,
            async ({ modules }) => {
                const pages = await walk(modules.pg, principal, true);
                expect(await walk(modules.drizzle, principal, true)).to.deep.equal(pages);
                // Later ids are newer
                expect(pages.flat()).to.deep.equal(visibleIds.toReversed());
                expect(pages.slice(0, -1).every(page => page.length === 2)).to.equal(true);
            }
        );
    }

    for (const name of ['pg', 'drizzle'] as const) {
        withData.test(
            `Checks the documents a join returned by their keys alone, loaded by the ${name} module, in the join's order`,
            async ({ modules }) => {
                const gate = createGate(documentsPolicy, {
                    principal: { kind: 'user', id: users.cy },
                    now: NOW,
                    audit: () => {},
                    sources: modules[name].sources,
                });
                const keys = await modules.drizzle.sharedWithMe(users.cy, { limit: 10 });

                const { visible, deniedCount } = await gate.fromKeys('document', keys, {
                    views: ['envelope'],
                    mode: 'filter',
                });

                // 18 is archived, 16 and 14 have expired, and 15 is shared for the body only
                expect(visible.map(row => [row.id, row.title])).to.deep.equal([
                    [13, 'Shared for an hour'],
                    [12, 'Shared for good'],
                ]);
                expect(deniedCount).to.equal(4);
            }
        );
    }
});
