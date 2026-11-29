import { FieldEncoder } from './encoding.js';
import { IdempotencyKeysHeaderValueError, IdempotencyKeysOptionError } from './errors.js';

/**
 * What identifies a key: the caller, the operation, and the key it sent.
 */
export interface IdentityInput {
    /**
     * Who is calling: a user or tenant id, so one caller's key never touches another's.
     */
    readonly scope: string;
    /**
     * Which operation the request is for, e.g. an OpenAPI `operationId`. With one, the same key on another
     * operation is another key. Without one, a key is one key across everything the scope calls.
     */
    readonly operation?: string;
    /**
     * The key the request sent.
     */
    readonly key: string;
}

/**
 * What a reused key must match.
 */
export interface FingerprintInput {
    /**
     * As received. `DELETE`, `GET`, `HEAD`, `OPTIONS`, `POST` and `PUT` are upper-cased in any case, as `fetch` does;
     * other methods are case-sensitive.
     */
    readonly method: string;
    /**
     * Path and query exactly as received (`/notes?draft=1`), not decoded or normalized.
     */
    readonly target: string;
    /**
     * The request's headers as `[name, value]` pairs, in the order received. A `Headers` object fits as is. Values hold
     * one character per byte received (`U+0000` to `U+00FF`), as `Headers` gives them.
     */
    readonly headers: Iterable<readonly [string, string]>;
    /**
     * Names of the headers that are part of the fingerprint, in any case and order.
     */
    readonly named: readonly string[];
    /**
     * Raw body: bytes, or a string as UTF-8. Empty for a request without one. Never hashed for a `GET` or `HEAD`
     * request, which `fetch` can't give a body.
     */
    readonly body: string | Uint8Array;
}

/**
 * The methods `fetch` upper-cases in any case when it builds a `Request`
 * ([Fetch, normalize a method](https://fetch.spec.whatwg.org/#concept-method-normalize)). Other methods are
 * case-sensitive, as in HTTP.
 */
const normalizedMethods: ReadonlySet<string> = new Set([
    'DELETE',
    'GET',
    'HEAD',
    'OPTIONS',
    'POST',
    'PUT',
]);

/**
 * Upper-cases ASCII letters only, as `fetch`'s "byte-uppercase" does: `toUpperCase()` would also map other letters
 * (`ſ` to `S`, `ﬆ` to `ST`), making `poſt` a `POST`.
 *
 * @param value - Any string
 * @returns It with `a` to `z` upper-cased
 */
const asciiUpper = (value: string): string =>
    value.replaceAll(/[a-z]+/gv, letters => letters.toUpperCase());

/**
 * Lower-cases ASCII letters only, as `fetch`'s "byte-lowercase" does for header names: `toLowerCase()` would also map
 * other letters (the Kelvin sign `K` to `k`).
 *
 * @param value - Any string
 * @returns It with `A` to `Z` lower-cased
 */
const asciiLower = (value: string): string =>
    value.replaceAll(/[A-Z]+/gv, letters => letters.toLowerCase());

/**
 * Normalizes a method as `fetch` does, so a server that gets the method as received hashes it the same: a
 * byte-case-insensitive match is byte-uppercased ([Fetch, normalize a method](https://fetch.spec.whatwg.org/#concept-method-normalize)).
 *
 * @param method - Method as received
 * @returns The method, upper-cased if `fetch` would
 */
const normalizeMethod = (method: string): string => {
    const upper = asciiUpper(method);
    return normalizedMethods.has(upper) ? upper : method;
};

/**
 * Orders strings by code point, which is the byte order of their UTF-8, unlike `<` on UTF-16 code units (which puts
 * `😀` before `\uFFFD`).
 *
 * @param a - A string
 * @param b - Another
 * @returns Negative when `a` comes first, positive when `b` does, zero when equal
 */
const byCodePoint = (a: string, b: string): number => {
    // Iterating a string gives its code points
    const left = Array.from(a, char => char.codePointAt(0)!);
    const right = Array.from(b, char => char.codePointAt(0)!);
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
        const difference = left[i]! - right[i]!;
        if (difference !== 0) {
            return difference;
        }
    }
    return left.length - right.length;
};

const maxLatin1 = 0xff;

/**
 * Checks that a string hashed as UTF-8 is well-formed Unicode: a lone surrogate has no UTF-8, and encoding it as
 * `U+FFFD` would make it collide with a real `U+FFFD`.
 *
 * @param option - Name of the value, for the error
 * @param value - Value to hash
 * @returns The value
 * @throws {IdempotencyKeysOptionError} When it holds a lone surrogate
 */
export const wellFormed = <T extends string | undefined>(option: string, value: T): T => {
    if (value?.isWellFormed() === false) {
        throw new IdempotencyKeysOptionError(option, value, 'must be well-formed Unicode');
    }
    return value;
};

/**
 * The methods whose requests `fetch` can't give a body, so their body is never hashed.
 */
const bodilessMethods: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * Encodes a header value back to the bytes received: `fetch`'s `Headers` gives each byte as one character from
 * `U+0000` to `U+00FF`, so each character is one byte, never UTF-8.
 *
 * @param name - Header name, for the error
 * @param value - Header value
 * @returns Its bytes
 * @throws {IdempotencyKeysHeaderValueError} When a character is above `U+00FF`, which no request can hold
 */
const latin1 = (name: string, value: string): Uint8Array =>
    Uint8Array.from(value, char => {
        const code = char.codePointAt(0)!;
        if (code > maxLatin1) {
            throw new IdempotencyKeysHeaderValueError(name, value);
        }
        return code;
    });

/**
 * Hashes a key's identity, as the spec's `identity`.
 *
 * @param input - Scope, operation and key
 * @returns SHA-256, as 64 lower-case hex characters
 * @rejects {IdempotencyKeysOptionError} When the scope, operation or key isn't well-formed Unicode
 */
export const computeIdentity = async ({
    scope,
    operation,
    key,
}: IdentityInput): Promise<string> => {
    const encoder = new FieldEncoder();
    return encoder
        .field(wellFormed('scope', scope))
        .field(wellFormed('operation', operation) ?? null)
        .field(wellFormed('key', key))
        .sha256();
};

/**
 * Hashes a request's fingerprint, as the spec's `fingerprint`.
 *
 * @param input - Method, target, headers and body
 * @returns SHA-256, as 64 lower-case hex characters
 * @rejects {IdempotencyKeysHeaderValueError} When a named header's value holds a character above `U+00FF`
 * @rejects {IdempotencyKeysOptionError} When the method, target or a named header's name isn't well-formed Unicode
 */
export const computeFingerprint = async ({
    method,
    target,
    headers,
    named,
    body,
}: FingerprintInput): Promise<string> => {
    // In byte order of their UTF-8, never by locale
    const names = [...new Set(named.map(name => asciiLower(wellFormed('named', name))))].toSorted(
        byCodePoint
    );
    const values = new Map<string, string[]>(names.map(name => [name, []]));
    for (const [name, value] of headers) {
        values.get(asciiLower(name))?.push(value);
    }

    const normalized = normalizeMethod(wellFormed('method', method));
    const encoder = new FieldEncoder();
    encoder.field(normalized).field(wellFormed('target', target)).uint32(names.length);
    for (const name of names) {
        const list = values.get(name)!;
        encoder.field(name).field(list.length === 0 ? null : latin1(name, list.join(', ')));
    }
    return encoder.field(bodilessMethods.has(normalized) ? '' : body).sha256();
};
