import type { CodeImplementation } from '#internal/lib/analyze.js';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import { definePolicy } from '#internal/lib/policy.js';

/**
 * A small policy for what the example domain doesn't have: an integer subject, a code rule, a rule that isn't
 * copy-safe in an allow position, a self-delegation, a deny rule that delegates to another resource (so that
 * resource's loader is required), a deny rule without a reason, and a rule that reads a delegation it may stop
 * needing before its tier (`board`).
 *
 * Item tiers: `banned` (1), `flag` (2), `score` (3), `visible(item.summary, via id)` (4, a self-delegation) and
 * `visible(team.main, via teamId)` (5).
 */
export const labDocument = {
    lamassu: '0.3',
    subject: 'integer',
    facts: [{ name: 'banned', type: 'boolean' }],
    resources: {
        team: {
            key: ['id'],
            columns: { id: 'integer', open: 'boolean' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                main: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'open',
                            condition: { eq: [{ column: 'open' }, { literal: true }] },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
            },
        },
        item: {
            key: ['id'],
            columns: {
                id: 'integer',
                ownerId: 'integer',
                teamId: 'integer?',
                status: 'string',
                title: 'string',
                secret: 'string',
            },
            immutable: ['ownerId', 'teamId'],
            facts: [
                { name: 'flag', key: ['id'], type: 'boolean' },
                { name: 'score', key: ['id'], type: 'integer' },
            ],
            code: [{ name: 'isOpen', columns: ['status'], facts: ['flag'] }],
            views: {
                summary: {
                    columns: ['id', 'title'],
                    allow: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                        { name: 'open', condition: { code: 'isOpen' }, reason: 'closed' },
                        {
                            name: 'scored',
                            condition: { gt: [{ fact: 'score' }, { literal: 5 }] },
                            reason: 'closed',
                        },
                    ],
                    deny: [
                        {
                            name: 'banned',
                            condition: { eq: [{ fact: 'banned' }, { literal: true }] },
                            reason: 'banned',
                        },
                    ],
                    boundary: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                    ],
                },
                detail: {
                    columns: ['id', 'secret'],
                    allow: [
                        {
                            name: 'summaryVisible',
                            condition: { visible: { view: 'item.summary', via: ['id'] } },
                        },
                    ],
                    deny: [
                        {
                            name: 'draft',
                            condition: { eq: [{ column: 'status' }, { literal: 'draft' }] },
                            reason: 'draft',
                        },
                        {
                            name: 'teamClosed',
                            condition: {
                                not: { visible: { view: 'team.main', via: ['teamId'] } },
                            },
                        },
                    ],
                    boundary: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                    ],
                },
                board: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'flaggedOrTeam',
                            condition: {
                                or: [
                                    {
                                        and: [
                                            { visible: { view: 'item.summary', via: ['id'] } },
                                            { eq: [{ fact: 'flag' }, { literal: true }] },
                                        ],
                                    },
                                    { visible: { view: 'team.main', via: ['teamId'] } },
                                ],
                            },
                        },
                    ],
                    deny: [],
                    boundary: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                    ],
                },
            },
        },
    },
} as const satisfies PolicyDocument;

/**
 * The lab's code rule: an item is open when its status is `open` and it's flagged. A status of `weird` makes it
 * return a string, which a code rule mustn't.
 *
 * @param row - the item's declared columns
 * @param facts - the item's declared facts
 * @returns whether the item is open
 */
export const isOpen: CodeImplementation = (row, facts) =>
    row.status === 'weird'
        ? ('yes' as unknown as boolean)
        : row.status === 'open' && facts.flag === true;

/**
 * Defines the lab policy.
 *
 * @param implementation - the `isOpen` code rule, the plain one by default
 * @returns the policy, typed loosely as every document is
 */
export const labPolicy = (
    implementation: CodeImplementation = isOpen
): ReturnType<typeof definePolicy> =>
    definePolicy(labDocument, { code: { item: { isOpen: implementation } } });

/**
 * Lab rows: item 1 is owned by user 7, items 2 and 3 by user 8. Item 2 is open; item 3 is closed but scored 9.
 */
export const labItems = [
    { id: 1, ownerId: 7, teamId: 1, status: 'closed', title: 'One', secret: 's1' },
    { id: 2, ownerId: 8, teamId: 1, status: 'open', title: 'Two', secret: 's2' },
    { id: 3, ownerId: 8, teamId: 2, status: 'closed', title: 'Three', secret: 's3' },
    { id: 4, ownerId: 8, teamId: null, status: 'closed', title: 'Four', secret: 's4' },
] as const;

/**
 * Values for the lab: team 1 is open, team 2 isn't; item 2 is flagged; item 3 scores 9. Items have no rows, so a load
 * of one would find nothing.
 */
export const labWorld = {
    facts: { banned: false },
    resources: {
        team: {
            rows: [
                { id: 1, open: true },
                { id: 2, open: false },
            ],
        },
        item: {
            facts: {
                flag: [
                    { key: { id: 1 }, value: false },
                    { key: { id: 2 }, value: true },
                    { key: { id: 3 }, value: false },
                    { key: { id: 4 }, value: false },
                ],
                score: [
                    { key: { id: 1 }, value: 0 },
                    { key: { id: 2 }, value: 0 },
                    { key: { id: 3 }, value: 9 },
                    { key: { id: 4 }, value: 1 },
                ],
            },
        },
    },
} as const satisfies MemoryWorld;
