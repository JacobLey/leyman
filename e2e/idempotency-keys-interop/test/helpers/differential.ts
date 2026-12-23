/**
 * Differential testing of the two implementations: each case runs on the TypeScript implementation, on the Go one
 * (through the `differential` command of `e2e/idempotency-keys-interop-go`, whose doc comment gives its protocol), and
 * on a model of SPEC.md written here from the spec alone, and every answer must be the same.
 *
 * The model reads request targets with `whatwg-url`, the URL Standard's reference implementation, as the spec defines
 * a target by the URL Standard rather than by any one runtime's `URL`.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { IdempotencyStore } from 'idempotency-keys';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as fc from 'fast-check';
import { URL as WhatwgUrl } from 'whatwg-url';
import {
    computeFingerprint,
    computeIdentity,
    IdempotencyKeys,
    IdempotencyKeysOptionError,
    parseIdempotencyKey,
} from 'idempotency-keys';

/**
 * The Go command, built by the tests, as the Go server is (see `servers.ts`).
 */
const goBinary = path.join(
    fileURLToPath(new URL('../..', import.meta.url)),
    'bin',
    'idempotency-keys-differential'
);
const goProject = fileURLToPath(new URL('../../../idempotency-keys-interop-go', import.meta.url));

/**
 * Builds the Go command. Go's build cache keeps a rebuild to about a second.
 */
export const buildGoDifferential = async (): Promise<void> => {
    await promisify(execFile)('go', ['build', '-o', goBinary, './differential'], {
        cwd: goProject,
    });
};

/**
 * The origin an origin-form target is concatenated onto, as the interop servers do.
 */
// eslint-disable-next-line sonarjs/no-clear-text-protocols -- An origin to parse targets against, never fetched
const origin = 'http://interop';

const textEncoder = new TextEncoder();
// Keeps a leading byte order mark, which is part of the target, as Go's `RequestTarget` reads it
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

const utf8 = (value: string): Uint8Array => textEncoder.encode(value);
const latin1 = (value: string): Uint8Array => Buffer.from(value, 'latin1');
const fromLatin1 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('latin1');
const b64 = (bytes: Uint8Array): string => Uint8Array.from(bytes).toBase64();
const concat = (parts: readonly Uint8Array[]): Uint8Array => Buffer.concat(parts);

const surrogates = { min: 0xd800, max: 0xdfff };
const continuation = 0x80;
const sixBits = 0x40;

/**
 * WTF-8: UTF-8, except that a lone surrogate is encoded as if it were a code point, so a string that isn't well-formed
 * still has bytes, which Go reads as a string that isn't UTF-8.
 *
 * @param value - Any string
 * @returns Its bytes
 */
const wtf8 = (value: string): Uint8Array =>
    concat(
        // Iterating a string gives each code point, and each lone surrogate alone
        Array.from(value, char => {
            const code = char.codePointAt(0)!;
            if (code < surrogates.min || code > surrogates.max) {
                return utf8(char);
            }
            // The three bytes of a code point from U+0800 to U+FFFF
            return Uint8Array.of(
                0xe0 + Math.floor(code / sixBits ** 2),
                continuation + (Math.floor(code / sixBits) % sixBits),
                continuation + (code % sixBits)
            );
        })
    );

/**
 * ASCII lower case, which is how HTTP and fetch compare header names (fetch's "byte-lowercase").
 *
 * @param value - Any string
 * @returns Its ASCII letters in lower case
 */
export const asciiLower = (value: string): string =>
    value.replaceAll(/[A-Z]+/gv, letters => letters.toLowerCase());

const asciiUpper = (value: string): string =>
    value.replaceAll(/[a-z]+/gv, letters => letters.toUpperCase());

/**
 * Whether a method's request has no body in `fetch`: `GET` or `HEAD`, in any case, as `fetch` normalizes them.
 *
 * @param value - Method
 * @returns Whether `fetch` can't give its request a body
 */
const hasNoBody = (value: string): boolean => ['GET', 'HEAD'].includes(asciiUpper(value));

const joinValues = (values: readonly Uint8Array[]): Uint8Array =>
    concat(values.flatMap((value, i) => (i === 0 ? [value] : [utf8(', '), value])));

// ---------------------------------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A request as a server receives it: header values are bytes, and the target the raw bytes of the request line.
 */
export interface HandleCase {
    readonly method: string;
    readonly target: Uint8Array;
    readonly headers: readonly (readonly [string, Uint8Array])[];
    readonly body: Uint8Array;
    readonly scope: string;
    readonly operation: string | undefined;
    readonly named: readonly string[];
}

export interface FingerprintCase {
    readonly method: string;
    readonly target: string;
    readonly headers: readonly (readonly [string, Uint8Array])[];
    readonly named: readonly string[];
    readonly body: Uint8Array;
}

export interface IdentityCase {
    readonly scope: string;
    readonly operation: string | undefined;
    readonly key: string;
}

/**
 * The answer to a request: `claimed` with its identity and fingerprint, or why there is no claim.
 */
export type HandleOutcome =
    | { readonly outcome: 'claimed'; readonly identity: string; readonly fingerprint: string }
    | {
          readonly outcome:
              | 'invalid-key'
              | 'no-key'
              | 'option-error'
              | 'parser-rejected'
              | 'request-rejected'
              | 'target-failure';
      };

export type KeyOutcome = { readonly error: true } | { readonly key: string | null };

// ---------------------------------------------------------------------------------------------------------------------
// The Go implementation
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The Go implementation, one long-lived process answering a case per line, in order.
 */
export class GoDifferential {
    readonly #child: ChildProcessWithoutNullStreams;
    /**
     * Who waits on each line, by its number.
     */
    readonly #pending = new Map<number, (line: string) => void>();
    #sent = 0;
    #received = 0;
    #stderr = '';

    private constructor(child: ChildProcessWithoutNullStreams) {
        this.#child = child;
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            this.#stderr += chunk;
        });
        createInterface({ input: child.stdout }).on('line', line => {
            const resolve = this.#pending.get(this.#received);
            this.#pending.delete(this.#received);
            this.#received++;
            resolve?.(line);
        });
        child.on('exit', code => {
            for (const resolve of this.#pending.values()) {
                resolve(JSON.stringify({ exit: code, stderr: this.#stderr }));
            }
            this.#pending.clear();
        });
    }

    public static start(): GoDifferential {
        return new GoDifferential(spawn(goBinary, [], { stdio: ['pipe', 'pipe', 'pipe'] }));
    }

    public async target(raw: Uint8Array): Promise<string> {
        const result = await this.#run({ op: 'target', raw: b64(raw) });
        return result.target as string;
    }

    public async key(values: readonly Uint8Array[]): Promise<KeyOutcome> {
        const result = await this.#run({ op: 'key', values: values.map(value => b64(value)) });
        return result.error === true
            ? { error: true }
            : { key: (result.key as string | undefined) ?? null };
    }

    public async identity({ scope, operation, key }: IdentityCase): Promise<string> {
        const result = await this.#run({
            op: 'identity',
            scope: b64(wtf8(scope)),
            operation: operation === undefined ? null : b64(wtf8(operation)),
            key: b64(wtf8(key)),
        });
        return result.identity as string;
    }

    public async fingerprint(input: FingerprintCase): Promise<string> {
        const result = await this.#run({
            op: 'fingerprint',
            method: b64(wtf8(input.method)),
            target: b64(wtf8(input.target)),
            headers: input.headers.map(([name, value]) => [b64(wtf8(name)), b64(value)]),
            named: input.named.map(name => b64(wtf8(name))),
            body: b64(input.body),
        });
        return result.fingerprint as string;
    }

    public async handle(input: HandleCase): Promise<HandleOutcome> {
        const result = await this.#run({
            op: 'handle',
            method: b64(utf8(input.method)),
            target: b64(input.target),
            headers: input.headers.map(([name, value]) => [b64(utf8(name)), b64(value)]),
            body: b64(input.body),
            scope: b64(wtf8(input.scope)),
            operation: input.operation === undefined ? null : b64(wtf8(input.operation)),
            named: input.named.map(name => b64(utf8(name))),
        });
        const { outcome, identity, fingerprint } = result as Record<string, string>;
        // In the order the other implementations give, so outcomes compare as JSON
        return (
            outcome === 'claimed' ? { outcome, identity, fingerprint } : { outcome }
        ) as HandleOutcome;
    }

    public async close(): Promise<void> {
        const exited = once(this.#child, 'exit');
        this.#child.stdin.end();
        await exited;
    }

    /**
     * Sends a case, and reads its result.
     *
     * @param input - The case
     * @returns Its result
     * @rejects {Error} When the command exited, with what it wrote to stderr
     */
    async #run(input: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
        const line = await new Promise<string>(resolve => {
            this.#pending.set(this.#sent, resolve);
            this.#sent++;
            this.#child.stdin.write(`${JSON.stringify(input)}\n`);
        });
        const result = JSON.parse(line) as Record<string, unknown>;
        if ('exit' in result) {
            throw new Error(`The Go differential exited: ${String(result.stderr)}`);
        }
        return result;
    }
}

// ---------------------------------------------------------------------------------------------------------------------
// The TypeScript implementation
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Whether a raw target is in absolute form, parsed alone rather than after the origin: its scheme is `http` or
 * `https`, in any case.
 *
 * @param text - Raw target, decoded
 * @returns Whether it is parsed alone
 */
const isAbsoluteForm = (text: string): boolean => /^https?:/iv.test(text);

/**
 * The URL a raw target is parsed as: alone in absolute form, else after the origin.
 *
 * @param raw - Raw target bytes
 * @returns The URL to parse
 */
export const targetUrl = (raw: Uint8Array): string => {
    const text = textDecoder.decode(raw);
    return isAbsoluteForm(text) ? text : `${origin}${text}`;
};

/**
 * The authority of an absolute-form target, as received and without any userinfo, which a server takes as the
 * request's host rather than the `Host` header (RFC 9112, section 3.2.2), as the spec says. Only for a target whose
 * authority both net/http and the URL Standard read the same: `//`, then no backslash before the path.
 *
 * @param raw - Raw target bytes
 * @returns Its authority, or `null` for an origin-form target, or one without a host
 */
export const absoluteFormHost = (raw: Uint8Array): Uint8Array | null => {
    const match = /^https?:\/\/(?:[^#\/?\\]*@)?(?<host>[^#\/?@\\]+)(?:[#\/?]|$)/iv.exec(
        fromLatin1(raw)
    );
    return match ? latin1(match.groups!.host!) : null;
};

const isOws = (byte: number | undefined): boolean => byte === 0x20 || byte === 0x09;

/**
 * Drops the leading and trailing spaces and tabs an HTTP parser drops from a header value.
 *
 * @param value - Header value
 * @returns Without them
 */
const trimOws = (value: Uint8Array): Uint8Array => {
    let start = 0;
    let end = value.length;
    while (start < end && isOws(value[start])) {
        start++;
    }
    while (end > start && isOws(value[end - 1])) {
        end--;
    }
    return value.subarray(start, end);
};

/**
 * The headers a server's request has: those sent, then a `Host` (unless sent) and a `Content-Length`, as the Go
 * command writes them out. Values without the leading and trailing spaces and tabs an HTTP parser drops.
 *
 * @param input - The request
 * @returns Its headers, values as bytes
 */
const wireHeaders = (input: HandleCase): (readonly [string, Uint8Array])[] => {
    const headers = input.headers.map(([name, value]) => [name, trimOws(value)] as const);
    if (headers.every(([name]) => asciiLower(name) !== 'host')) {
        headers.push(['Host', utf8('interop')]);
    }
    headers.push(['Content-Length', utf8(String(input.body.byteLength))]);
    return headers;
};

/**
 * The headers of the request a server hands on: the headers received, with an absolute-form target's authority as the
 * `Host`, which RFC 9112 has the server take instead of the header received.
 *
 * @param input - The request as received
 * @returns Its headers, values as bytes
 */
const requestHeaders = (input: HandleCase): (readonly [string, Uint8Array])[] => {
    const headers = wireHeaders(input);
    const host = absoluteFormHost(input.target);
    return host === null
        ? headers
        : [...headers.filter(([name]) => asciiLower(name) !== 'host'), ['Host', host]];
};

interface Claim {
    readonly identity: string;
    readonly fingerprint: string;
}

/**
 * A store that claims every key, and records each claim.
 *
 * @param claims - Where to record the claims
 * @returns A store that records into `claims`
 */
const recordingStore = (claims: Claim[]): IdempotencyStore => ({
    claim: async ({ identity, fingerprint }) => {
        claims.push({ identity, fingerprint });
        return { state: 'claimed' };
    },
    complete: async () => true,
    release: async () => true,
});

export const tsImplementation = {
    /**
     * `handle()`, on the request a server builds as the interop server does: the origin and raw target concatenated
     * (or the target alone in absolute form), with the headers received.
     *
     * @param input - The request
     * @returns The outcome
     * @rejects {Error} When `handle()` answers with anything but a claim, a run without a key, or a `400`
     */
    handle: async (input: HandleCase): Promise<HandleOutcome> => {
        let request: Request;
        try {
            request = new Request(targetUrl(input.target), {
                method: input.method,
                headers: requestHeaders(input).map(([name, value]) => [name, fromLatin1(value)]),
                // `fetch` can't give a GET or HEAD request a body, so a server drops it
                body:
                    input.body.byteLength === 0 || hasNoBody(input.method)
                        ? null
                        : new Uint8Array(input.body),
            });
        } catch {
            return { outcome: 'request-rejected' };
        }
        const claims: Claim[] = [];
        const runs: true[] = [];
        const keys = new IdempotencyKeys({
            store: recordingStore(claims),
            fingerprintHeaders: input.named,
            onError: error => {
                throw error;
            },
        });
        let response: Response;
        try {
            response = await keys.handle(
                request,
                {
                    scope: input.scope,
                    ...(input.operation !== undefined && { operation: input.operation }),
                },
                async () => {
                    runs.push(true);
                    return new Response(null, { status: 204 });
                }
            );
        } catch (error) {
            if (error instanceof IdempotencyKeysOptionError) {
                return { outcome: 'option-error' };
            }
            throw error;
        }
        const [claim] = claims;
        if (claim) {
            return { outcome: 'claimed', ...claim };
        }
        if (runs.length > 0) {
            return { outcome: 'no-key' };
        }
        if (response.status === 400) {
            return { outcome: 'invalid-key' };
        }
        throw new Error(`Unexpected response ${response.status}`);
    },
    key: (values: readonly Uint8Array[]): KeyOutcome => {
        try {
            return { key: parseIdempotencyKey(values.map(value => fromLatin1(value))) };
        } catch {
            return { error: true };
        }
    },
    identity: async ({ scope, operation, key }: IdentityCase): Promise<string> =>
        computeIdentity({ key, scope, ...(operation !== undefined && { operation }) }),
    fingerprint: async (input: FingerprintCase): Promise<string> =>
        computeFingerprint({
            method: input.method,
            target: input.target,
            headers: input.headers.map(([name, value]) => [name, fromLatin1(value)] as const),
            named: input.named,
            body: input.body,
        }),
};

// ---------------------------------------------------------------------------------------------------------------------
// The spec
// ---------------------------------------------------------------------------------------------------------------------

const normalizedMethods: ReadonlySet<string> = new Set([
    'DELETE',
    'GET',
    'HEAD',
    'OPTIONS',
    'POST',
    'PUT',
]);

const absentField = 0xffffffff;

const uint32 = (value: number): Uint8Array => {
    const bytes = new Uint8Array(4);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, value);
    return bytes;
};

const field = (bytes: Uint8Array | null): Uint8Array =>
    bytes === null ? uint32(absentField) : concat([uint32(bytes.byteLength), bytes]);

const sha256 = (parts: readonly Uint8Array[]): string =>
    createHash('sha256').update(concat(parts)).digest('hex');

/**
 * Compares strings by their UTF-8 bytes, which is code point order.
 *
 * @param a - A string
 * @param b - Another
 * @returns Negative, zero or positive
 */
const byteOrder = (a: string, b: string): number => Buffer.compare(utf8(a), utf8(b));

const maxKeyLength = 255;
const keyChars = /^[\u{20}-\u{7E}]*$/v;

/**
 * Reads a Structured Field String ([RFC 9651, section 4.2.5](https://www.rfc-editor.org/rfc/rfc9651#section-4.2.5))
 * that takes up the whole value.
 *
 * @param value - Header value, starting with a quote
 * @returns Its content, or `null` when it isn't one string
 */
const sfString = (value: string): string | null => {
    let content = '';
    for (let i = 1; i < value.length; i++) {
        const char = value[i]!;
        if (char === '"') {
            return i === value.length - 1 ? content : null;
        }
        if (char === '\\') {
            i++;
            const next = value[i];
            if (next !== '"' && next !== '\\') {
                return null;
            }
            content += next;
        } else if (keyChars.test(char)) {
            content += char;
        } else {
            return null;
        }
    }
    return null;
};

export const model = {
    /**
     * The target the spec hashes for a raw target: parsed by the URL Standard, its path and non-empty query.
     *
     * @param raw - Raw target bytes, decoded as UTF-8 (each invalid sequence a U+FFFD)
     * @returns The target, or `null` when the URL Standard fails to parse it
     */
    target: (raw: Uint8Array): string | null => {
        let url: WhatwgUrl;
        try {
            url = new WhatwgUrl(targetUrl(raw));
        } catch {
            return null;
        }
        return url.pathname + url.search;
    },
    /**
     * The key of an `Idempotency-Key` header's values: joined by `, `, then a Structured Field String's content, or
     * the value as it is when not quoted (without a comma), of 1 to 255 characters from 0x20 to 0x7E.
     *
     * @param values - The header's values, as bytes
     * @returns The key, `null` without a header, or an error
     */
    key: (values: readonly Uint8Array[]): KeyOutcome => {
        if (values.length === 0) {
            return { key: null };
        }
        const value = fromLatin1(joinValues(values));
        let key: string | null = value.includes(',') ? null : value;
        if (value.startsWith('"')) {
            key = sfString(value);
        }
        return key === null || key.length === 0 || key.length > maxKeyLength || !keyChars.test(key)
            ? { error: true }
            : { key };
    },
    /**
     * The identity of a scope, operation and key.
     *
     * @param input - Scope, operation and key
     * @returns The identity, or `null` for a scope, operation or key that isn't well-formed Unicode, which the spec
     * doesn't hash
     */
    identity: ({ scope, operation, key }: IdentityCase): string | null => {
        if ([scope, operation ?? '', key].some(part => !part.isWellFormed())) {
            return null;
        }
        return sha256([
            field(utf8(scope)),
            field(operation === undefined ? null : utf8(operation)),
            field(utf8(key)),
        ]);
    },
    /**
     * The fingerprint of a request's parts.
     *
     * @param input - Method, target, headers (names as sent, values as bytes), named headers and body
     * @returns The fingerprint, or `null` when the method, target or a name isn't well-formed Unicode
     */
    fingerprint: (input: FingerprintCase): string | null => {
        if ([input.method, input.target, ...input.named].some(part => !part.isWellFormed())) {
            return null;
        }
        // Fetch, normalize a method: a byte-case-insensitive match is byte-uppercased
        const upper = asciiUpper(input.method);
        const method = normalizedMethods.has(upper) ? upper : input.method;
        const names = [...new Set(input.named.map(name => asciiLower(name)))].toSorted(byteOrder);
        const parts = [field(utf8(method)), field(utf8(input.target)), uint32(names.length)];
        // Never a GET or HEAD request's body, which `fetch` can't give one
        const body = hasNoBody(method) ? new Uint8Array() : input.body;
        for (const name of names) {
            const values = input.headers
                .filter(([header]) => asciiLower(header) === name)
                .map(([, value]) => value);
            parts.push(field(utf8(name)), field(values.length === 0 ? null : joinValues(values)));
        }
        parts.push(field(body));
        return sha256(parts);
    },
    /**
     * What `handle()` (or the Go middleware) does with a request, by the spec.
     *
     * @param input - The request
     * @returns The outcome, or `target-failure` when the URL Standard can't parse its target
     */
    handle: (input: HandleCase): HandleOutcome => {
        const headers = requestHeaders(input);
        const key = model.key(
            headers
                .filter(([name]) => asciiLower(name) === 'idempotency-key')
                .map(([, value]) => value)
        );
        if ('error' in key) {
            return { outcome: 'invalid-key' };
        }
        if (key.key === null) {
            return { outcome: 'no-key' };
        }
        const identity = model.identity({
            key: key.key,
            scope: input.scope,
            operation: input.operation,
        });
        if (identity === null || input.scope === '' || input.operation === '') {
            return { outcome: 'option-error' };
        }
        const target = model.target(input.target);
        if (target === null) {
            return { outcome: 'target-failure' };
        }
        const fingerprint = model.fingerprint({
            headers,
            target,
            method: input.method,
            named: input.named,
            body: input.body,
        })!;
        return { outcome: 'claimed', identity, fingerprint };
    },
};

// ---------------------------------------------------------------------------------------------------------------------
// Comparisons
// ---------------------------------------------------------------------------------------------------------------------

/**
 * Outcomes that say a case never reached the implementation: net/http's parser refused the request, `fetch` couldn't
 * build it, or the URL Standard fails to parse its target, where the spec defines no target to hash.
 */
const unreached = new Set<HandleOutcome['outcome']>([
    'parser-rejected',
    'request-rejected',
    'target-failure',
]);

/**
 * How each implementation's answer differs from the spec's, by name of the implementation, empty when they all
 * agree. An implementation that never received the case (see {@link unreached}) is left out, as is every case whose
 * target the URL Standard fails to parse.
 */
export type Differences = Readonly<Record<string, unknown>>;

/**
 * What an implementation answers to a part the spec doesn't hash: `IdempotencyKeysOptionError`.
 */
const rejected = 'IdempotencyKeysOptionError';

/**
 * A hash, or the name of the error it rejects with.
 *
 * @param hash - The hash being computed
 * @returns It, or its error's name
 */
const outcomeOf = async (hash: Promise<string>): Promise<string> => {
    try {
        return await hash;
    } catch (error) {
        return error instanceof IdempotencyKeysOptionError ? rejected : String(error);
    }
};

const differing = (expected: unknown, answers: Readonly<Record<string, unknown>>): Differences => {
    const json = JSON.stringify(expected);
    return Object.fromEntries(
        Object.entries(answers).filter(([, answer]) => JSON.stringify(answer) !== json)
    );
};

/**
 * A request with a valid key, so its target is hashed.
 *
 * @param target - Raw target
 * @returns A POST of it with the key `k`
 */
const keyedRequest = (target: Uint8Array): HandleCase => ({
    target,
    method: 'POST',
    headers: [['Idempotency-Key', utf8('k')]],
    body: new Uint8Array(),
    scope: 'scope',
    operation: undefined,
    named: [],
});

export const differences = {
    /**
     * Go's target, and the fingerprint the TypeScript `handle()` hashes for it (unless `fetch` can't build its
     * request), against the URL Standard's.
     *
     * @param go - The Go command, running
     * @param raw - Raw target bytes
     * @returns How they differ
     */
    target: async (go: GoDifferential, raw: Uint8Array): Promise<Differences> => {
        const expected = model.target(raw);
        if (expected === null) {
            // The spec defines no target, and fetch can't build a Request, while Go's RequestTarget never fails (it
            // gives "/" for "]"): telling these apart would take the URL Standard's host parser, IDNA included, which
            // Go's standard library lacks, so the Go implementation documents the difference instead
            return {};
        }
        const ts = await tsImplementation.handle(keyedRequest(raw));
        const result = differing(expected, { go: await go.target(raw) });
        return ts.outcome === 'request-rejected'
            ? result
            : { ...result, ...differing(model.handle(keyedRequest(raw)), { ts }) };
    },
    key: async (go: GoDifferential, values: readonly Uint8Array[]): Promise<Differences> =>
        differing(model.key(values), {
            go: await go.key(values),
            ts: tsImplementation.key(values),
        }),
    /**
     * A scope, operation or key that isn't well-formed must be rejected, which only the TypeScript implementation's
     * hash can do: Go's `ComputeIdentity` returns no error (`Begin` rejects such a part), so Go is left out of those.
     *
     * @param go - The Go command, running
     * @param input - Scope, operation and key
     * @returns How they differ
     */
    identity: async (go: GoDifferential, input: IdentityCase): Promise<Differences> => {
        const expected = model.identity(input);
        if (expected === null) {
            return differing(rejected, { ts: await outcomeOf(tsImplementation.identity(input)) });
        }
        return differing(expected, {
            go: await go.identity(input),
            ts: await tsImplementation.identity(input),
        });
    },
    /**
     * A method, target or name that isn't well-formed must be rejected, which only the TypeScript implementation's
     * hash can do: Go's `ComputeFingerprint` returns no error, and Go only hashes ones that are (see its doc).
     *
     * @param go - The Go command, running
     * @param input - What the hash reads
     * @returns How they differ
     */
    fingerprint: async (go: GoDifferential, input: FingerprintCase): Promise<Differences> => {
        const expected = model.fingerprint(input);
        if (expected === null) {
            return differing(rejected, {
                ts: await outcomeOf(tsImplementation.fingerprint(input)),
            });
        }
        return differing(expected, {
            go: await go.fingerprint(input),
            ts: await tsImplementation.fingerprint(input),
        });
    },
    handle: async (go: GoDifferential, input: HandleCase): Promise<Differences> => {
        const expected = model.handle(input);
        if (unreached.has(expected.outcome)) {
            return {};
        }
        const answers = Object.entries({
            go: await go.handle(input),
            ts: await tsImplementation.handle(input),
        }).filter(([, answer]) => !unreached.has(answer.outcome));
        return differing(expected, Object.fromEntries(answers));
    },
};

// ---------------------------------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------------------------------

const bytesOf = (...values: readonly (string | number[])[]): Uint8Array[] =>
    values.map(value => (typeof value === 'string' ? utf8(value) : Uint8Array.from(value)));

/**
 * Pieces of a target the URL Standard treats specially: separators, dot segments in every encoding, the characters of
 * each percent-encode set, controls, and malformed percent-encodings and UTF-8.
 */
const targetPieces = bytesOf(
    '/',
    '\\',
    '.',
    '..',
    '%2e',
    '%2E',
    '.%2e',
    '%2e.',
    '%2e%2E',
    '%',
    '%2',
    '%zz',
    '%41',
    '%2f',
    '?',
    '#',
    '&',
    '=',
    "'",
    '"',
    '<',
    '>',
    '`',
    '{',
    '}',
    '|',
    '^',
    '[',
    ']',
    '@',
    ':',
    ';',
    '!',
    '$',
    '(',
    ')',
    '*',
    '+',
    ',',
    '~',
    '-',
    '_',
    'a',
    'Z',
    '0',
    'notes',
    ' ',
    '\t',
    '\n',
    '\r',
    '\u{0}',
    '\u{1}',
    '\u{1F}',
    '\u{7F}',
    'é',
    'ß',
    '\u{A0}',
    '\u{3000}',
    '\u{FFFD}',
    '\u{FEFF}',
    '🐦',
    [0xff],
    [0x80],
    [0xc0, 0xaf],
    [0xc2],
    [0xe2, 0x82],
    [0xe2, 0x82, 0x41],
    [0xed, 0xa0, 0x80],
    [0xf0, 0x9f, 0x90],
    [0xf4, 0x90, 0x80, 0x80],
    [0xf8, 0x88, 0x80, 0x80, 0x80]
);

/**
 * How a raw target starts: mostly origin form, then absolute form in every spelling, asterisk form, and starts no
 * server sends.
 */
/* eslint-disable sonarjs/no-clear-text-protocols -- Absolute-form targets, never fetched */
const targetStarts = bytesOf(
    '/',
    '/',
    '/',
    '/',
    '/',
    '/',
    '//',
    '\\',
    '',
    '*',
    'http://host',
    'http://host/',
    'HTTPS://user:pw@host:8443',
    'hTtP:',
    'http:\\\\host\\',
    'https:///',
    'http://[::1]',
    'http://host:80',
    'ftp://host/',
    ' /',
    '\u{1}/'
);
/* eslint-enable sonarjs/no-clear-text-protocols */

const piece = fc.oneof(
    { arbitrary: fc.constantFrom(...targetPieces), weight: 8 },
    { arbitrary: fc.string({ unit: 'binary', maxLength: 3 }).map(utf8), weight: 1 },
    { arbitrary: fc.uint8Array({ minLength: 1, maxLength: 3 }), weight: 1 }
);

/**
 * Raw targets, of any bytes, though mostly the ones the URL Standard treats specially.
 */
export const rawTarget: fc.Arbitrary<Uint8Array> = fc
    .tuple(fc.constantFrom(...targetStarts), fc.array(piece, { maxLength: 12 }))
    .map(([start, pieces]) => concat([start, ...pieces]));

/**
 * Raw targets an HTTP/1.1 request line can carry: no space, and no control a parser refuses.
 */
const requestLineTarget: fc.Arbitrary<Uint8Array> = fc
    .oneof(
        // Mostly origin form, which net/http's parser takes unless a percent-encoding is malformed
        {
            arbitrary: fc
                .array(piece, { maxLength: 12 })
                .map(pieces => concat([utf8('/'), ...pieces])),
            weight: 4,
        },
        { arbitrary: rawTarget, weight: 1 }
    )
    .map(raw => raw.filter(byte => byte > 0x20 && byte !== 0x7f))
    .filter(raw => raw.length > 0);

const printableChar = fc.integer({ min: 0x20, max: 0x7e }).map(code => String.fromCodePoint(code));
const printable = (maxLength: number): fc.Arbitrary<string> =>
    fc.string({ unit: printableChar, maxLength });

/**
 * Content of a Structured Field String, quotes and backslashes escaped.
 *
 * @param length - Characters of content, before escaping
 * @returns Content of that length, escaped
 */
const escapedContent = (length: number): fc.Arbitrary<string> =>
    fc
        .array(fc.oneof(printableChar, fc.constantFrom('"', '\\')), {
            minLength: length,
            maxLength: length,
        })
        .map(chars =>
            chars.map(char => (char === '"' || char === '\\' ? `\\${char}` : char)).join('')
        );

/**
 * Values of an `Idempotency-Key` header, as bytes: keys, strings, lengths around the limit, and malformed strings.
 */
const keyValue: fc.Arbitrary<Uint8Array> = fc
    .oneof(
        printable(40),
        fc.constantFrom(254, 255, 256).map(length => 'k'.repeat(length)),
        fc
            .constantFrom(0, 1, 254, 255, 256)
            .chain(escapedContent)
            .map(content => `"${content}"`),
        fc
            .tuple(
                fc.constantFrom('"', ''),
                fc.array(
                    fc.oneof(
                        printableChar,
                        fc.constantFrom(
                            '"',
                            '\\',
                            '\\"',
                            '\\\\',
                            '\\a',
                            ',',
                            ', ',
                            '\t',
                            'é',
                            '\u{0}',
                            '\u{7F}'
                        )
                    ),
                    { maxLength: 12 }
                ),
                fc.constantFrom('"', '', '" ', '"x', '",')
            )
            .map(([open, chars, close]) => `${open}${chars.join('')}${close}`)
    )
    .map(latin1)
    .chain(value =>
        fc.oneof(
            { arbitrary: fc.constant(value), weight: 9 },
            { arbitrary: fc.uint8Array(), weight: 1 }
        )
    );

/**
 * The values of an `Idempotency-Key` header, one for each time a request has it.
 */
export const keyValues: fc.Arbitrary<Uint8Array[]> = fc.array(keyValue, { maxLength: 3 });

/**
 * Strings of any UTF-16 code units, lone surrogates included.
 */
const anyUnits = fc.string({
    unit: fc.integer({ min: 0, max: 0xffff }).map(code => String.fromCodePoint(code)),
    maxLength: 6,
});

/**
 * A scope or operation: any string, sometimes empty, sometimes not well-formed.
 */
const part: fc.Arbitrary<string> = fc.oneof(
    { arbitrary: fc.string({ unit: 'grapheme', minLength: 1, maxLength: 8 }), weight: 4 },
    { arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 8 }), weight: 2 },
    { arbitrary: anyUnits, weight: 1 },
    { arbitrary: fc.constant(''), weight: 1 }
);

export const identityCase: fc.Arbitrary<IdentityCase> = fc.record({
    scope: part,
    operation: fc.option(part, { nil: undefined }),
    key: fc.oneof(printable(10), part),
});

const tokenChar = fc.constantFrom(
    ...Array.from(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!#$%&'*+-.^_`|~",
        char => char
    )
);

/**
 * A random spelling of a word: each ASCII letter in either case.
 *
 * @param word - Word to spell
 * @returns Its spellings
 */
const anyCase = (word: string): fc.Arbitrary<string> =>
    fc
        .array(fc.boolean(), { minLength: word.length, maxLength: word.length })
        .map(upper =>
            word.replaceAll(/./gv, (char, offset: number) =>
                upper[offset] === true ? char.toUpperCase() : char.toLowerCase()
            )
        );

const headerName: fc.Arbitrary<string> = fc.oneof(
    fc.constantFrom('Content-Type', 'Accept', 'X-A', 'Authorization').chain(anyCase),
    fc.string({ unit: tokenChar, minLength: 1, maxLength: 6 })
);

const forbiddenValueBytes: ReadonlySet<number> = new Set([0x00, 0x0a, 0x0d]);

/**
 * Drops what no header value holds: NUL, CR and LF.
 *
 * @param value - Any bytes
 * @returns A header value
 */
const headerValueOf = (value: Uint8Array): Uint8Array =>
    value.filter(byte => !forbiddenValueBytes.has(byte));

/**
 * A header value an HTTP parser passes on: any bytes but NUL, CR and LF, sometimes with spaces and tabs around.
 */
const headerValue: fc.Arbitrary<Uint8Array> = fc.uint8Array({ maxLength: 8 }).map(headerValueOf);

/**
 * Methods a server passes on: each of fetch's normalized methods in any case, and other tokens. Never `CONNECT`,
 * `TRACE` or `TRACK`, which `fetch` can't build a `Request` for, and `QUERY` only in upper case: Node.js's `fetch`
 * (undici 8) upper-cases it as it does the six methods the Fetch Standard names
 * (https://fetch.spec.whatwg.org/#concept-method-normalize), which it isn't, so `handle()` never sees it as received.
 * A known runtime difference, which the spec and README state.
 */
const method: fc.Arbitrary<string> = fc.oneof(
    fc.constantFrom('DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH').chain(anyCase),
    fc.constant('QUERY'),
    fc
        .string({ unit: tokenChar, minLength: 1, maxLength: 7 })
        .filter(value => !['CONNECT', 'QUERY', 'TRACE', 'TRACK'].includes(asciiUpper(value)))
);

export const handleCase: fc.Arbitrary<HandleCase> = fc
    .record({
        method,
        target: requestLineTarget,
        headers: fc.array(
            fc.oneof(
                {
                    arbitrary: fc.tuple(anyCase('Idempotency-Key'), keyValue.map(headerValueOf)),
                    weight: 3,
                },
                { arbitrary: fc.tuple(headerName, headerValue), weight: 2 },
                {
                    arbitrary: fc.tuple(
                        anyCase('Host'),
                        fc.constantFrom('interop', 'other', '').map(utf8)
                    ),
                    weight: 1,
                }
            ),
            { maxLength: 5 }
        ),
        body: fc.uint8Array({ maxLength: 16 }),
        scope: part,
        // An empty operation is none in Go, and an error in TypeScript, so only none or a non-empty one
        operation: fc.option(
            part.filter(value => value !== ''),
            { nil: undefined }
        ),
        named: fc.array(
            fc.oneof(
                headerName,
                fc.constantFrom('Idempotency-Key', 'Host', 'Content-Length').chain(anyCase)
            ),
            { maxLength: 4 }
        ),
    })
    .map(input => ({
        ...input,
        // A named Host is compared for an origin-form target, where it's the header, and an absolute-form one whose
        // authority net/http and the URL Standard read alike (see `absoluteFormHost`)
        named:
            input.target[0] === 0x2f || absoluteFormHost(input.target) !== null
                ? input.named
                : input.named.filter(name => asciiLower(name) !== 'host'),
    }));

/**
 * Header names for the hash functions, which a server picks: tokens, and other strings no request can hold.
 */
const namedHeader: fc.Arbitrary<string> = fc.oneof(
    { arbitrary: headerName, weight: 4 },
    { arbitrary: fc.string({ unit: 'binary', minLength: 1, maxLength: 3 }), weight: 1 },
    {
        arbitrary: fc.constantFrom(
            '\u{212A}',
            'K',
            'k',
            '\u{130}',
            'İd',
            'ß',
            'ẞ',
            'ﬆ',
            '\u{FFFD}',
            '😀',
            'é',
            'É'
        ),
        weight: 1,
    }
);

/**
 * Methods for the hash functions: tokens, and strings whose Unicode case mapping, unlike fetch's ASCII one, would
 * make them one of the normalized methods.
 */
const anyMethod: fc.Arbitrary<string> = fc.oneof(
    { arbitrary: method, weight: 4 },
    {
        arbitrary: fc.constantFrom(
            'po\u{17F}t',
            'po\u{FB06}',
            'PUT\u{131}',
            'gEt',
            'delete\u{17F}',
            '\u{FB06}',
            'oPtIoNs',
            '\u{131}',
            'ß'
        ),
        weight: 1,
    },
    { arbitrary: fc.string({ unit: 'binary', maxLength: 6 }), weight: 1 }
);

export const fingerprintCase: fc.Arbitrary<FingerprintCase> = fc.record({
    method: anyMethod,
    target: fc.string({ unit: 'binary', maxLength: 12 }),
    // ASCII names, each in one spelling: Go's `Header` holds a name's spellings apart, in no order of arrival
    headers: fc
        .array(fc.tuple(headerName, fc.uint8Array({ maxLength: 6 })), { maxLength: 5 })
        .map(headers => {
            const spelling = new Map<string, string>();
            return headers.map(([name, value]) => {
                const lower = asciiLower(name);
                if (!spelling.has(lower)) {
                    spelling.set(lower, name);
                }
                return [spelling.get(lower)!, value] as const;
            });
        }),
    named: fc.array(namedHeader, { maxLength: 4 }),
    body: fc.uint8Array({ maxLength: 16 }),
});
