import { readFile } from 'node:fs/promises';
import { CheckPackageAcceptError } from './errors.js';

/**
 * A problem that is known and left as it is.
 */
export interface AcceptedProblem {
    /**
     * The whole problem, exactly as it is reported.
     */
    readonly problem: string;
    /**
     * Why it isn't fixed.
     */
    readonly reason: string;
}

/**
 * Takes the accepted problems out of those found. One that isn't found is a problem itself, so the list never holds an
 * exception for something that was fixed since, or that changed.
 *
 * @param problems - each problem found
 * @param accepted - each problem to accept
 * @returns what is left, and a note for each accepted problem with its reason
 */
export const acceptProblems = (
    problems: readonly string[],
    accepted: readonly AcceptedProblem[]
): { readonly problems: readonly string[]; readonly notes: readonly string[] } => {
    const found = new Set(problems);
    const known = new Set(accepted.map(({ problem }) => problem));
    return {
        problems: [
            ...problems.filter(problem => !known.has(problem)),
            ...accepted
                .filter(({ problem }) => !found.has(problem))
                .map(
                    ({ problem }) =>
                        `accept: a problem no longer reported is accepted. Remove it: ${problem}`
                ),
        ],
        notes: accepted
            .filter(({ problem }) => found.has(problem))
            .map(({ problem, reason }) => `accepted (${reason}): ${problem}`),
    };
};

const isFilled = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

const isAcceptedProblem = (value: unknown): value is AcceptedProblem =>
    typeof value === 'object' &&
    value !== null &&
    'problem' in value &&
    'reason' in value &&
    isFilled(value.problem) &&
    isFilled(value.reason);

/**
 * Reads a JSON file of accepted problems.
 *
 * @param path - the file
 * @returns its problems
 * @rejects {CheckPackageAcceptError} when the file can't be read, or isn't an array of problems with a reason each
 */
export const readAccepted = async (path: string): Promise<readonly AcceptedProblem[]> => {
    let content: unknown;
    try {
        content = JSON.parse(await readFile(path, 'utf8'));
    } catch (error) {
        throw new CheckPackageAcceptError(`Can't read ${path}: ${(error as Error).message}`, {
            cause: error,
        });
    }
    const values: readonly unknown[] = Array.isArray(content) ? content : [content];
    const accepted = values.filter(value => isAcceptedProblem(value));
    if (!Array.isArray(content) || accepted.length < values.length) {
        throw new CheckPackageAcceptError(
            `${path} must be an array of { "problem": "<exactly as reported>", "reason": "<why>" }`
        );
    }
    return accepted;
};
