// eslint-disable-next-line @typescript-eslint/naming-convention -- `__esModule` is the flag bundlers set on a transpiled module
type ExtractDefault<T> = T extends { __esModule?: boolean; default: infer U }
    ? // eslint-disable-next-line @typescript-eslint/naming-convention -- `__esModule` is the flag bundlers set on a transpiled module
      U extends { __esModule?: boolean; default: infer V }
        ? V
        : U
    : T;

/**
 * Whether `value` holds a module's default export under `default`: a module namespace (tagged
 * `Module` by Node.js, or by a bundler such as webpack) or CommonJS transpiled from ESM (flagged
 * `__esModule`), with a `default` key.
 *
 * The key is checked with `in` rather than for `undefined`, so a module whose default export is
 * `undefined` or `null` is unwrapped like any other, as the return type says. A module with no
 * default export at all, such as one of only named exports, has no `default` key and is not.
 *
 * @param value - any value
 * @returns whether `value.default` is the module's default export
 */
const hasDefaultExport = (value: unknown): value is { default: unknown } =>
    typeof value === 'object' &&
    value !== null &&
    'default' in value &&
    ((value as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag] === 'Module' ||
        // eslint-disable-next-line @typescript-eslint/naming-convention, no-underscore-dangle -- `__esModule` is the flag bundlers set on a transpiled module
        (value as { __esModule?: unknown }).__esModule === true);

/**
 * With ESM it is possible to export both a default value and multiple named exports.
 * With CJS it is possible to "mock" ESM functionality with a `__esModule=true` flag
 * but still only export a single "default" export, or multiple named exports.
 *
 * This helper method detects when a library tries to do a "default" export with other named values
 * and returns the "intended" default value.
 *
 * It also handles CJS exports that export an entire object via `module.exports = {}` rather than export syntax,
 * as well as extracting the `default` (if exists) from a dynamic import.
 *
 * Note there is not "namedImport" equivalent because it is assumed module loaders successfully parse that
 * out for both CJS and ESM.
 *
 * @param mod - "default" export that might be wrapped in another layer
 * @returns unwrapped module
 */
export const defaultImport = <T>(mod: T): ExtractDefault<T> => {
    // Up to twice, as the return type unwraps: Node.js' namespace of transpiled CommonJS holds its
    // `exports` under `default`, and those hold the real default under `default` again
    const outer = hasDefaultExport(mod) ? mod.default : mod;
    return (hasDefaultExport(outer) ? outer.default : outer) as ExtractDefault<T>;
};
