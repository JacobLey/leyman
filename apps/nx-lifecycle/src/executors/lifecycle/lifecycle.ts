import type { ExecutorContext } from '@nx/devkit';
import type { LifecycleOptionsOrConfig } from '#internal/lifecycle/schema.js';
import { lifecycleInternal } from '#internal/lifecycle/lifecycle-internal.js';

export type SimpleExecutorContext = Pick<ExecutorContext, 'projectsConfigurations' | 'root'>;

/**
 * Nx executor for lifecycle file management.
 *
 * Loads the `nx.json` + `project.json`s for all projects,
 * calculates the new targets and dependencies,
 * and fails if any file is out of date, or with `check: false` writes them.
 *
 * @param options - options provided directly, or where to load them from
 * @param context - Nx executor context
 * @returns success, as failures throw
 */
export const lifecycle = async (
    options: LifecycleOptionsOrConfig,
    context: SimpleExecutorContext
): Promise<{ success: boolean }> => {
    await lifecycleInternal(options, {
        root: context.root,
        projects: Object.entries(context.projectsConfigurations.projects).map(
            ([name, { root, targets }]) => ({ name, root, targets })
        ),
    });

    return { success: true };
};
