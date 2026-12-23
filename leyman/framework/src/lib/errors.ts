/**
 * Why a repository can't be audited: a file it can't do without is missing or malformed, or npm's registry can't be
 * read. What the message names is to be fixed there, not in the audit.
 */
export class AuditError extends Error {
    public override readonly name = 'AuditError';
}
