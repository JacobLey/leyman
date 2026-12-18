import type { DocumentsData } from '@leyman/demo-lamassu-documents';
import type { Key } from 'lamassu';
import { documentsPolicy } from '@leyman/demo-lamassu-documents';
import { expect } from '@leyman/expect';
import { createGate } from 'lamassu';
import {
    checkCandidates,
    checkExactCount,
    checkRelation,
    compareWithReference,
} from 'lamassu/testing';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { principals } from '#test/helpers/principals.js';
import { documentRows, folders, NOW, relationRows, users } from '#test/helpers/seed.js';

const moduleNames = ['pg', 'drizzle'] as const;

const gateFor = (data: DocumentsData, principal: (typeof principals)[number]['principal']) =>
    createGate(documentsPolicy, { principal, now: NOW, audit: () => {}, sources: data.sources });

for (const name of moduleNames) {
    suite(`The ${name} data module`, () => {
        const withData = withDatabase();

        for (const { label, principal, reference, visibleIds } of principals) {
            withData.test(
                `Fetches exactly the documents ${label} may see, by the translator's exact scope`,
                async ({ modules }) => {
                    const data = modules[name];
                    expect(
                        await checkCandidates({
                            policy: documentsPolicy,
                            gate: gateFor(data, principal),
                            resource: 'document',
                            views: ['envelope'],
                            rows: documentRows,
                            fetch: data.fetchDocuments,
                            // Small batches, so a fetch to the end goes through several pages
                            batchSize: 2,
                        })
                    ).to.deep.equal({
                        candidates: visibleIds.length,
                        allowed: visibleIds.length,
                        exact: true,
                    });
                }
            );

            withData.test(`Counts the documents ${label} may see`, async ({ modules }) => {
                const data = modules[name];
                expect(
                    await checkExactCount({
                        gate: gateFor(data, principal),
                        resource: 'document',
                        views: ['envelope'],
                        rows: documentRows,
                        count: data.countDocuments,
                    })
                ).to.equal(visibleIds.length);
            });

            withData.test(
                `Decides each document for ${label} as the reference model does`,
                async ({ modules }) => {
                    await compareWithReference({
                        policy: documentsPolicy,
                        gate: gateFor(modules[name], principal),
                        resource: 'document',
                        views: ['envelope'],
                        rows: documentRows,
                        reference,
                    });
                }
            );
        }

        withData.test(
            'Loads folder ancestors as folder_closure holds them',
            async ({ modules }) => {
                await checkRelation({
                    policy: documentsPolicy,
                    resource: 'folder',
                    fact: 'folderAncestors',
                    load: modules[name].sources.resources.folder!.facts!.folderAncestors!,
                    relation: relationRows.folderAncestors,
                    // And a folder that doesn't exist
                    keys: [...folders.keys(), 99].map(id => ({ id })),
                });
            }
        );

        withData.test('Loads org ancestors as org_closure holds them', async ({ modules }) => {
            const { facts } = modules[name].sources.resources.document;
            await checkRelation({
                policy: documentsPolicy,
                resource: 'document',
                fact: 'orgAncestors',
                load: facts.orgAncestors!,
                relation: relationRows.orgAncestors,
                keys: [1, 3, 6, 99].map(orgId => ({ orgId })),
            });
            await checkRelation({
                policy: documentsPolicy,
                resource: 'document',
                fact: 'recipientAncestors',
                load: facts.recipientAncestors!,
                relation: relationRows.recipientAncestors,
                // A document sent nowhere has a null key, which matches no row
                keys: [3, 5, null].map(recipientOrgId => ({ recipientOrgId })),
            });
        });

        for (const [label, subject] of Object.entries(users)) {
            withData.test(
                `Loads ${label}'s shares as doc_shares holds them`,
                async ({ modules }) => {
                    await checkRelation({
                        policy: documentsPolicy,
                        resource: 'document',
                        fact: 'share',
                        load: modules[name].sources.resources.document.facts.share!,
                        relation: relationRows.share,
                        keys: documentRows.map(({ id }): Key => ({ id })),
                        subject,
                    });
                }
            );
        }

        withData.test('Loads legal holds as legal_holds holds them', async ({ modules }) => {
            await checkRelation({
                policy: documentsPolicy,
                resource: 'document',
                fact: 'legalHold',
                load: modules[name].sources.resources.document.facts.legalHold,
                relation: relationRows.legalHold,
                keys: documentRows.map(({ id }) => ({ id })),
            });
        });

        withData.test("Loads a workspace's org as workspaces holds it", async ({ modules }) => {
            await checkRelation({
                policy: documentsPolicy,
                resource: 'document',
                fact: 'workspace',
                load: modules[name].sources.resources.document.facts.workspace,
                relation: relationRows.workspace,
                // And a workspace that doesn't exist
                keys: [1, 6, 99].map(workspaceId => ({ workspaceId })),
            });
        });
    });
}
