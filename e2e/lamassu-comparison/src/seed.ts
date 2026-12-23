import type { Database } from '#internal/database.js';
import { createDatabase, demoSql } from '#internal/database.js';

/**
 * The time every gate runs at, in milliseconds, as in the demo.
 */
export const now = 1_800_000_000_000;

// A member of workspace 1, and nothing else
const ada = 1;
// Holds a share of folder 22, in workspace 2
const dee = 2;
// Holds a share of document 300001, in workspace 3
const cy = 3;
// The author of every document, never a reader in the cases
const gus = 4;

/**
 * The users of the small dataset, by name.
 */
export const users = { ada, dee, cy, gus } as const;

// The first of the 1,502 documents in workspace 1, which ada sees
const visibleDocument = 100_001;
const alsoVisibleDocument = 100_002;
// In workspace 3, which ada can't see
const hiddenDocument = 300_001;
// In workspace 1, under a legal hold
const heldDocument = 101_501;
// In folder 22, which is shared with dee; folder 21 above it isn't
const filedDocument = 200_001;

/**
 * Documents of the small dataset the cases read.
 */
export const documents = {
    visible: visibleDocument,
    alsoVisible: alsoVisibleDocument,
    hidden: hiddenDocument,
    held: heldDocument,
    filed: filedDocument,
} as const;

const sharedFolder = 22;
const unsharedFolder = 21;

/**
 * Folders of the small dataset: 22 is shared with dee, and 21, above it, isn't.
 */
export const folders = { shared: sharedFolder, unshared: unsharedFolder } as const;

/**
 * How many documents ada sees: every one in workspace 1 but the held and the archived one.
 */
export const adaVisible = 1500;

/**
 * The small dataset, after the demo's `schema.sql`: three orgs with a workspace each, and four users. Workspace 1
 * holds 1,502 documents ada sees through her membership, but for one under a legal hold and one archived. Workspace 2
 * has two folders, 22 below 21, and dee holds a share of 22, where its 20 documents are. Workspace 3's 20 documents
 * are hidden from everyone here but cy, who holds a share of the first. Later ids are newer.
 */
const smallSeed = `
SET authz.plan = 'unsafe:seed';
INSERT INTO orgs VALUES (1, NULL), (2, 1), (3, NULL);
INSERT INTO org_closure VALUES (1, 1, 0), (2, 2, 0), (1, 2, 1), (3, 3, 0);
INSERT INTO workspaces VALUES (1, 1), (2, 2), (3, 3);
INSERT INTO users VALUES (${users.ada}, false), (${users.dee}, false), (${users.cy}, false), (${users.gus}, false);
INSERT INTO memberships VALUES (${users.ada}, 1);
INSERT INTO folders VALUES (${folders.unshared}, 2, NULL), (${folders.shared}, 2, ${folders.unshared});
INSERT INTO folder_closure VALUES (21, 21), (22, 22), (21, 22);
INSERT INTO folder_shares VALUES (${folders.shared}, ${users.dee}, NULL);
INSERT INTO documents
SELECT 100000 + i, 1, 1, NULL, NULL, ${users.gus}, 1790000000000 + i * 60000, NULL, 'Workspace note ' || i
FROM generate_series(1, 1502) i;
INSERT INTO documents
SELECT 200000 + i, 2, 2, NULL, ${folders.shared}, ${users.gus}, 1790000000000 + i * 60000, NULL, 'Filed report ' || i
FROM generate_series(1, 20) i;
INSERT INTO documents
SELECT 300000 + i, 3, 3, NULL, NULL, ${users.gus}, 1790000000000 + i * 60000, NULL, 'Board minutes ' || i
FROM generate_series(1, 20) i;
UPDATE documents SET archived_at = 1795000000000 WHERE id = 101502;
INSERT INTO doc_shares VALUES (${documents.hidden}, ${users.cy}, ARRAY['envelope'], NULL);
INSERT INTO legal_holds VALUES (${documents.held});
`;

/**
 * Gives every document a body of 20 words from `w1` to `w<vocabulary>`, and a full-text index of it, for the search
 * case. Also drops the demo's tripwire, which refuses a write to documents outside an approved lamassu write: the
 * other libraries write without one.
 *
 * @param vocabulary - how many words there are
 * @returns the SQL
 */
const searchable = (vocabulary: number): string => `
DROP TRIGGER documents_require_write_plan ON documents;
ALTER TABLE documents ADD COLUMN body text;
SELECT setseed(0.17);
UPDATE documents SET body = array_to_string(
    ARRAY(SELECT 'w' || (1 + floor(random() * ${vocabulary}))::int FROM generate_series(1, 20) WHERE documents.id > 0),
    ' '
);
ALTER TABLE documents ADD COLUMN tsv tsvector GENERATED ALWAYS AS (to_tsvector('simple', body)) STORED;
CREATE INDEX documents_tsv ON documents USING gin (tsv);
ANALYZE;
`;

/**
 * A set of documents the search and cost cases run on, with who searches and for what.
 */
export interface Dataset {
    readonly database: Database;
    /**
     * Its size, as the report names it.
     */
    readonly documents: number;
    /**
     * The users who search and page, each a different way to see documents.
     */
    readonly personas: readonly number[];
    /**
     * The words searched for.
     */
    readonly words: readonly string[];
}

/**
 * Documents in the small dataset: 1,502 in workspace 1, and 20 in each of the others.
 */
const smallDocuments = 1542;
/**
 * Words the small dataset's bodies are drawn from: few, so each word matches many documents.
 */
const smallVocabulary = 15;

/**
 * The small dataset, with bodies of words from a vocabulary of 15, so each word matches many documents.
 *
 * @returns the dataset, whose database to drop once done
 */
export const createSmallDataset = async (): Promise<Dataset> => ({
    database: await createDatabase('small', [
        await demoSql('schema.sql'),
        smallSeed,
        searchable(smallVocabulary),
    ]),
    documents: smallDocuments,
    personas: [users.ada, users.dee, users.cy],
    words: ['w1', 'w7', 'w12'],
});

/**
 * Documents in the demo's bench dataset.
 */
const benchDocuments = 250_000;
/**
 * Words the bench dataset's bodies are drawn from.
 */
const benchVocabulary = 20_000;
// A member of the bench dataset's largest small workspace
const benchMember = 20_003;
// A holder of 60 shares
const benchSharee = 20_004;
// A member, sharee and admin at once
const benchEverything = 20_007;
/**
 * Words each bench persona searches for.
 */
const benchWords = 15;
/**
 * The step between the words searched for on the bench dataset: a prime, so they spread over the vocabulary.
 */
const benchWordStep = 7919;

// To the end of the file. Seeded by the nightly report alone: it takes 16 seconds, and tests run the small dataset
/* c8 ignore start */
/**
 * The demo's bench dataset: 250,000 documents in an org tree of 10,251 orgs, 20,000 users and its seven personas, with
 * bodies of words from a vocabulary of 20,000. Three personas search: a member of the largest small workspace, a
 * holder of 60 shares, and a member, sharee and admin at once.
 *
 * @returns the dataset, whose database to drop once done
 */
export const createBenchDataset = async (): Promise<Dataset> => ({
    database: await createDatabase('bench', [
        await demoSql('schema.sql'),
        await demoSql('bench-seed.sql'),
        searchable(benchVocabulary),
    ]),
    documents: benchDocuments,
    personas: [benchMember, benchSharee, benchEverything],
    words: Array.from(
        { length: benchWords },
        (_, i) => `w${1 + ((i * benchWordStep) % benchVocabulary)}`
    ),
});
