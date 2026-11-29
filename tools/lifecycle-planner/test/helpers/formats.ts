import type { DependencyFormat } from 'lifecycle-planner';

/**
 * Turborepo's format: `task`, `^task` for the packages a package depends on, and `pkg#task` (`//#task` for the root).
 */
export const turboFormat: DependencyFormat<string> = {
    getTaskName: dependency => dependency.replace(/^\^/v, '').replace(/^[^#]*#/v, ''),
    getLabel: dependency => dependency,
};

/**
 * An object form, like Nx's `{ "target": "build", "dependencies": true }`.
 */
export interface ObjectDependency {
    target: string;
    dependencies?: boolean;
}

export const objectFormat: DependencyFormat<ObjectDependency> = {
    getTaskName: ({ target }) => target,
    getLabel: ({ target }) => target,
};

/**
 * Freezes a value recursively, so a test fails if the code under test modifies its input.
 *
 * @param obj - value to freeze
 * @returns the same value, frozen
 */
export const deepFreeze = <T>(obj: T): T => {
    if (typeof obj === 'object' && obj !== null && !Object.isFrozen(obj)) {
        Object.freeze(obj);
        for (const value of Object.values(obj)) {
            deepFreeze(value);
        }
    }
    return obj;
};
