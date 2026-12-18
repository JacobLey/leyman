-- Documents in an org hierarchy: orgs under parent orgs, one workspace per org, folders in a tree per workspace,
-- documents (some sent to another org), per-document shares, folder shares and legal holds. Each hierarchy is kept
-- with its closure (every ancestor of a row, itself included), which is what the policy's relational facts read.
-- Timestamps are bigint milliseconds since the epoch, as lamassu compares them.
CREATE TABLE orgs (id int PRIMARY KEY, parent_id int REFERENCES orgs (id));
-- Ancestor/descendant pairs including self (depth 0).
CREATE TABLE org_closure (
    ancestor_id int NOT NULL,
    descendant_id int NOT NULL,
    depth int NOT NULL,
    PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX org_closure_descendant ON org_closure (descendant_id, ancestor_id);
-- Unique on (id, org_id) too, so a document can reference the pair: its org is its workspace's.
CREATE TABLE workspaces (id int PRIMARY KEY, org_id int NOT NULL REFERENCES orgs (id), UNIQUE (id, org_id));
CREATE TABLE users (id int PRIMARY KEY, suspended boolean NOT NULL DEFAULT false);
CREATE TABLE memberships (
    user_id int NOT NULL REFERENCES users (id),
    workspace_id int NOT NULL REFERENCES workspaces (id),
    PRIMARY KEY (user_id, workspace_id)
);
CREATE TABLE org_admins (
    user_id int NOT NULL REFERENCES users (id),
    org_id int NOT NULL REFERENCES orgs (id),
    PRIMARY KEY (user_id, org_id)
);
CREATE TABLE folders (
    id int PRIMARY KEY,
    workspace_id int NOT NULL REFERENCES workspaces (id),
    parent_id int REFERENCES folders (id)
);
CREATE INDEX folders_workspace ON folders (workspace_id, id);
CREATE TABLE folder_closure (
    ancestor_id int NOT NULL,
    descendant_id int NOT NULL,
    PRIMARY KEY (ancestor_id, descendant_id)
);
CREATE INDEX folder_closure_descendant ON folder_closure (descendant_id, ancestor_id);
CREATE TABLE folder_shares (
    folder_id int NOT NULL REFERENCES folders (id),
    user_id int NOT NULL REFERENCES users (id),
    expires_at bigint,
    PRIMARY KEY (user_id, folder_id)
);
CREATE TABLE documents (
    id int PRIMARY KEY,
    workspace_id int NOT NULL REFERENCES workspaces (id),
    org_id int NOT NULL REFERENCES orgs (id),
    recipient_org_id int REFERENCES orgs (id),
    folder_id int REFERENCES folders (id),
    created_by int NOT NULL REFERENCES users (id),
    created_at bigint NOT NULL,
    archived_at bigint,
    title text NOT NULL,
    -- A document belongs to its workspace's org: the org decides which admins see, archive and delete it
    FOREIGN KEY (workspace_id, org_id) REFERENCES workspaces (id, org_id)
);
CREATE INDEX documents_workspace ON documents (workspace_id, id);
CREATE INDEX documents_org ON documents (org_id, id);
CREATE INDEX documents_recipient ON documents (recipient_org_id, id) WHERE recipient_org_id IS NOT NULL;
CREATE INDEX documents_folder ON documents (folder_id, id) WHERE folder_id IS NOT NULL;
CREATE INDEX documents_creator ON documents (created_by, id);
-- The same, newest first, for pages ordered by created_at descending and then by id: each rule's SELECT reads its
-- newest rows first, and stops at the page's limit.
CREATE INDEX documents_newest ON documents (created_at DESC, id);
CREATE INDEX documents_workspace_newest ON documents (workspace_id, created_at DESC, id);
CREATE INDEX documents_org_newest ON documents (org_id, created_at DESC, id);
CREATE INDEX documents_recipient_newest ON documents (recipient_org_id, created_at DESC, id)
    WHERE recipient_org_id IS NOT NULL;
CREATE INDEX documents_folder_newest ON documents (folder_id, created_at DESC, id) WHERE folder_id IS NOT NULL;
CREATE INDEX documents_creator_newest ON documents (created_by, created_at DESC, id);
CREATE TABLE doc_shares (
    document_id int NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
    user_id int NOT NULL REFERENCES users (id),
    views text[] NOT NULL,
    expires_at bigint,
    PRIMARY KEY (user_id, document_id)
);
CREATE INDEX doc_shares_document ON doc_shares (document_id, user_id);
CREATE TABLE legal_holds (document_id int PRIMARY KEY REFERENCES documents (id));

-- The tripwire: documents change only in a write the gate approved. The applier sets `authz.plan` for its transaction
-- before it writes, and `unsafeRawWrite` sets it to the reason, so this refuses a statement on documents made without
-- either. It catches code that forgot the gate, not hostile code: anything on the connection can set the plan. The
-- setting outlives a transaction as '' rather than NULL, hence the nullif. One call per statement, not per row.
CREATE FUNCTION require_write_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF nullif(current_setting('authz.plan', true), '') IS NULL THEN
        RAISE EXCEPTION 'write to % outside an approved write: use the gate, or unsafeRawWrite with a reason', TG_TABLE_NAME
            USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NULL;
END
$$;
CREATE TRIGGER documents_require_write_plan BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE ON documents
    FOR EACH STATEMENT EXECUTE FUNCTION require_write_plan();
