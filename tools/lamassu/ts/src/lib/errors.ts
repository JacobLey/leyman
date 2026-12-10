/**
 * Base of every error `lamassu` throws.
 */
export abstract class LamassuError extends Error {}

/**
 * A policy document that isn't valid: its shape doesn't match `policy.schema.json`, or it names an unknown column,
 * fact, view or code rule, compares values of different types, or delegates in a cycle.
 */
export class LamassuPolicyError extends LamassuError {
    /**
     * Where in the document, as a JSON pointer (`/resources/document/views/body/deny/0/condition`).
     */
    public readonly path: string;
    /**
     * `shape` when the document doesn't match `policy.schema.json`, `meaning` when it does but can't be a policy.
     */
    public readonly kind: 'meaning' | 'shape';
    public constructor(kind: 'meaning' | 'shape', path: string, message: string) {
        super(`${path === '' ? '/' : path}: ${message}`);
        this.name = 'LamassuPolicyError';
        this.kind = kind;
        this.path = path;
    }
}

/**
 * A code rule that didn't return a boolean.
 */
export class LamassuCodeRuleError extends LamassuError {
    public readonly resource: string;
    public readonly rule: string;
    public constructor(resource: string, rule: string, message: string) {
        super(`Code rule ${resource}.${rule}: ${message}`);
        this.name = 'LamassuCodeRuleError';
        this.resource = resource;
        this.rule = rule;
    }
}
