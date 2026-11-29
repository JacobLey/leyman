import { createContainer, createModule } from 'haywire';
import { turboLifecycleCliBinding } from './cli.js';
import { lifecycleCommandBinding } from './commands/lifecycle-command.js';

export const cliModule = createModule(turboLifecycleCliBinding).addBinding(lifecycleCommandBinding);

export const cliContainer = createContainer(cliModule);
