import type { Verdict } from '#internal/lib/verdict.js';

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
     * Where in the document, as a JSON pointer (`/resources/document/views/body/deny/0/condition`). For a key the
     * typed builder refuses, where in the schema and rules as written.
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
 * A gate that can't be created or used as asked: a missing source for a fact a deny rule reads, a principal or `now`
 * that isn't valid, a scope naming an unknown view, a call naming an unknown resource or view, or a cursor that can't be
 * opened (its `cause` is what `open` threw).
 */
export class LamassuUsageError extends LamassuError {
    public constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = 'LamassuUsageError';
    }
}

/**
 * A row handed to the gate that lacks a column the rules read or holds a value of the wrong type. (A row a resource
 * loader returns with a bad column is a `LamassuLoaderError`.)
 */
export class LamassuRowError extends LamassuError {
    public readonly resource: string;
    public readonly column: string;
    public constructor(resource: string, column: string, message: string) {
        super(`${resource}.${column}: ${message}`);
        this.name = 'LamassuRowError';
        this.resource = resource;
        this.column = column;
    }
}

/**
 * A loader that broke its contract: it didn't answer every key it was asked for, returned a value (or a row with a
 * column) of the wrong type, or returned a row whose key isn't the one asked for. The gate fails closed: the call
 * rejects.
 */
export class LamassuLoaderError extends LamassuError {
    /**
     * The fact (`memberWorkspaces`, `document.share`) or resource loader (`document`) at fault.
     */
    public readonly loader: string;
    public constructor(loader: string, message: string) {
        super(`Loader ${loader}: ${message}`);
        this.name = 'LamassuLoaderError';
        this.loader = loader;
    }
}

/**
 * An applier that broke its contract: it didn't return one row (or `null`) per row it was given, or returned a row that
 * isn't, column for column, the one the approval holds. The write may have happened: the app rolls its transaction
 * back.
 */
export class LamassuApplyError extends LamassuError {
    public readonly resource: string;
    public constructor(resource: string, message: string) {
        super(`Applier for ${resource}: ${message}`);
        this.name = 'LamassuApplyError';
        this.resource = resource;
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

// How many denied rows and views the message of a LamassuDeniedError names; the verdicts list them all
const namedInMessage = 3;

/**
 * `require()` found rows the principal may not see. Carries the verdict of every denied row and view, in the order of
 * the rows passed.
 */
export class LamassuDeniedError extends LamassuError {
    public readonly verdicts: readonly Verdict[];
    public constructor(verdicts: readonly Verdict[]) {
        super(
            `Denied ${verdicts.length} of the required rows and views: ${verdicts
                .slice(0, namedInMessage)
                .map(
                    verdict => `${verdict.resource}.${verdict.view} ${JSON.stringify(verdict.key)}`
                )
                .join(', ')}${verdicts.length > namedInMessage ? ', ...' : ''}`
        );
        this.name = 'LamassuDeniedError';
        this.verdicts = verdicts;
    }
}
