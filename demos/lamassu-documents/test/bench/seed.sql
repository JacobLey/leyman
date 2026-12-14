-- Deterministic seed for the bench. "Now" is 1800000000000 ms throughout.
SELECT setseed(0.42);
-- Seeding writes documents outside any gate, so it names itself as the plan for its session
SET authz.plan = 'unsafe:seed';

-- Orgs. 1 is the big parent: 50 children (2..51), 5,000 grandchildren (52..5051), and 50 chains of 4 below the
-- first 50 grandchildren (5052..5251), so depth reaches 6. Then 4,000 small roots (5252..9251) and 1,000 children
-- of the first 1,000 of them (9252..10251).
INSERT INTO orgs SELECT 1, NULL;
INSERT INTO orgs SELECT i, 1 FROM generate_series(2, 51) i;
INSERT INTO orgs SELECT i, 2 + (i - 52) % 50 FROM generate_series(52, 5051) i;
INSERT INTO orgs SELECT 5052 + 4 * c + l, CASE WHEN l = 0 THEN 52 + c ELSE 5052 + 4 * c + l - 1 END
FROM generate_series(0, 49) c, generate_series(0, 3) l ORDER BY l, c;
INSERT INTO orgs SELECT i, NULL FROM generate_series(5252, 9251) i;
INSERT INTO orgs SELECT i, 5252 + (i - 9252) FROM generate_series(9252, 10251) i;

INSERT INTO org_closure
WITH RECURSIVE up (descendant_id, ancestor_id, depth) AS (
    SELECT id, id, 0 FROM orgs
    UNION ALL
    SELECT up.descendant_id, o.parent_id, up.depth + 1 FROM up JOIN orgs o ON o.id = up.ancestor_id
    WHERE o.parent_id IS NOT NULL
)
SELECT ancestor_id, descendant_id, depth FROM up;

-- One workspace per org, with the org's id.
INSERT INTO workspaces SELECT id, id FROM orgs;

-- Users 1..20000 (1% suspended) and the personas 20001..20007.
INSERT INTO users SELECT i, random() < 0.01 FROM generate_series(1, 20000) i;
INSERT INTO users SELECT i, false FROM generate_series(20001, 20007) i;
INSERT INTO memberships SELECT DISTINCT i, 1 + floor(random() * 10251)::int FROM generate_series(1, 20000) i;
INSERT INTO memberships SELECT DISTINCT i, 1 + floor(random() * 10251)::int FROM generate_series(1, 20000) i
WHERE random() < 0.3 ON CONFLICT DO NOTHING;
INSERT INTO org_admins SELECT DISTINCT 1 + floor(random() * 20000)::int, 1 + floor(random() * 10251)::int
FROM generate_series(1, 3000) ON CONFLICT DO NOTHING;

-- Folders: 5 per workspace in a binary tree (local index j's parent is floor((j - 1) / 2)), id = 5 * (ws - 1) + j + 1.
INSERT INTO folders SELECT 5 * (w - 1) + j + 1, w, CASE WHEN j = 0 THEN NULL ELSE 5 * (w - 1) + (j - 1) / 2 + 1 END
FROM generate_series(1, 10251) w, generate_series(0, 4) j ORDER BY j, w;
INSERT INTO folder_closure
WITH RECURSIVE up (descendant_id, ancestor_id) AS (
    SELECT id, id FROM folders
    UNION ALL
    SELECT up.descendant_id, f.parent_id FROM up JOIN folders f ON f.id = up.ancestor_id WHERE f.parent_id IS NOT NULL
)
SELECT ancestor_id, descendant_id FROM up;
INSERT INTO folder_shares SELECT DISTINCT 1 + floor(random() * 51255)::int, 1 + floor(random() * 20000)::int,
    CASE WHEN random() < 0.5 THEN NULL ELSE 1800000000000 + ((random() - 0.4) * 1e10)::bigint END
FROM generate_series(1, 20000) ON CONFLICT DO NOTHING;

-- 250,000 documents: 30% in the big tree's workspaces, 70% in small ones, both skewed so a few workspaces are
-- large. 80% in a folder of their workspace, 15% sent to another org, 5% archived.
INSERT INTO documents
SELECT i, w, w,
    CASE WHEN random() < 0.15 THEN 1 + floor(random() * 10251)::int END,
    CASE WHEN random() < 0.8 THEN 5 * (w - 1) + floor(random() * 5)::int + 1 END,
    1 + floor(random() * 20000)::int,
    1700000000000 + i * 100000::bigint,
    CASE WHEN random() < 0.05 THEN 1790000000000 END,
    'doc ' || i
FROM (
    SELECT i, CASE WHEN random() < 0.3 THEN 1 + floor(5251 * random() ^ 2)::int
                   ELSE 5252 + floor(5000 * random() ^ 3)::int END AS w
    FROM generate_series(1, 250000) i
) d;

INSERT INTO doc_shares SELECT DISTINCT ON (u, d) d, u,
    CASE WHEN random() < 0.6 THEN ARRAY['envelope'] ELSE ARRAY['envelope', 'body'] END,
    CASE WHEN r < 0.4 THEN NULL WHEN r < 0.7 THEN 1800000000000 + 1e9::bigint ELSE 1800000000000 - 1e9::bigint END
FROM (SELECT 1 + floor(random() * 250000)::int d, 1 + floor(random() * 20000)::int u, random() r
      FROM generate_series(1, 40000)) s;
INSERT INTO legal_holds SELECT DISTINCT 1 + floor(random() * 250000)::int FROM generate_series(1, 2000);

-- Personas.
-- 20001 administers the big parent (5,251 orgs in its tree).
INSERT INTO org_admins VALUES (20001, 1);
-- 20002 administers org 2 (105 orgs: itself, 100 grandchildren of the parent and one chain of 4).
INSERT INTO org_admins VALUES (20002, 2);
-- 20003 is a member of the small workspace with the most documents.
INSERT INTO memberships SELECT 20003, workspace_id FROM documents WHERE workspace_id > 5251
GROUP BY workspace_id ORDER BY count(*) DESC, workspace_id LIMIT 1;
-- 20004 holds 60 active shares on random documents, and nothing else.
INSERT INTO doc_shares SELECT d, 20004, ARRAY['envelope'], NULL
FROM (SELECT DISTINCT 1 + floor(random() * 250000)::int d FROM generate_series(1, 60)) s;
-- 20005 administers small org 9000, which 400 documents are sent to.
INSERT INTO org_admins VALUES (20005, 9000);
UPDATE documents SET recipient_org_id = 9000 WHERE id IN (SELECT 1 + floor(random() * 250000)::int FROM generate_series(1, 400));
-- 20006 has 5 folder shares on root folders of large small-org workspaces.
INSERT INTO folder_shares SELECT 5 * (workspace_id - 1) + 1, 20006, NULL FROM (
    SELECT workspace_id FROM documents WHERE workspace_id > 5251 GROUP BY workspace_id ORDER BY count(*) DESC, workspace_id
    OFFSET 1 LIMIT 5) w;
-- 20007: member of a mid-sized workspace, 30 shares, admin of a grandchild org with a chain below it.
INSERT INTO memberships SELECT 20007, workspace_id FROM documents WHERE workspace_id > 5251
GROUP BY workspace_id ORDER BY count(*) DESC, workspace_id OFFSET 40 LIMIT 1;
INSERT INTO doc_shares SELECT d, 20007, ARRAY['envelope'], 1800000000000 + 1e9::bigint
FROM (SELECT DISTINCT 1 + floor(random() * 250000)::int d FROM generate_series(1, 30)) s ON CONFLICT DO NOTHING;
INSERT INTO org_admins VALUES (20007, 60);

ANALYZE;
