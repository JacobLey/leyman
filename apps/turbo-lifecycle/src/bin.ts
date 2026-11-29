import { identifier } from 'haywire';
import { launch } from 'haywire-launcher';
import { TurboLifecycleCli } from './cli.js';
import { cliContainer } from './container.js';

export default launch(cliContainer, identifier(TurboLifecycleCli));
