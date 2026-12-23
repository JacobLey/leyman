import type { ExecutorContext, TargetConfiguration } from '@nx/devkit';

export interface NxContext {
    root: ExecutorContext['root'];
    projects: {
        name: string;
        root: string;
        /**
         * Every target Nx finds for the project, including the scripts of its `package.json`. Nx leaves it out for one
         * without any.
         */
        targets: Readonly<Record<string, Pick<TargetConfiguration, 'executor'>>> | undefined;
    }[];
}
