/**
 * Preloaded with `--import`: makes Biome and Prettier unresolvable, as in a project that installed neither, so
 * `format-file` leaves text unformatted.
 */
import { registerHooks } from 'node:module';

const formatters = ['@biomejs/biome', 'prettier'];

registerHooks({
    resolve: (specifier, context, nextResolve) => {
        if (formatters.some(name => specifier === name || specifier.startsWith(`${name}/`))) {
            throw Object.assign(new Error(`Cannot find package '${specifier}'`), {
                code: 'ERR_MODULE_NOT_FOUND',
            });
        }
        return nextResolve(specifier, context);
    },
});
