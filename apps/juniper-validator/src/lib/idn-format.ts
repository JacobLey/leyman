/**
 * Marks the format functions of `juniper-validator/idn` with their format's name, so `standaloneModule` can tell
 * them from a caller's own: generated code imports them from `juniper-validator/idn`, which it can only do for those
 * exact functions. Comparing them directly would make the main entry point load the idn tables.
 */
export const idnFormatName: unique symbol = Symbol('idnFormatName');

/**
 * A format function of `juniper-validator/idn`.
 */
export type IdnFormat = ((value: string) => boolean) & {
    readonly [idnFormatName]: 'idn-email' | 'idn-hostname';
};
