import type { Context } from 'mocha';
import type { Browser, BrowserType, Page } from 'playwright';
import type { Rolldown } from 'vite';
import { createCipheriv } from 'node:crypto';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { build } from 'vite';
import { expect } from '@leyman/expect';
import * as NodeIsoCrypto from 'iso-crypto';
import * as NodeBufferOutputs from 'iso-crypto/unsafe-buffer-outputs';
import * as NodeLegacy from 'iso-crypto/unsafe-legacy-errors';
import { before, suite } from 'mocha-chain';

/**
 * The iso-crypto API, and the same API from its two `unsafe` entry points.
 */
type IsoCrypto = typeof NodeIsoCrypto & {
    unsafeBufferOutputs: typeof NodeBufferOutputs;
    unsafeLegacyErrors: typeof NodeLegacy;
};

declare global {
    /**
     * Browser build of iso-crypto, assigned by the bundle.
     */
    var isoCrypto: IsoCrypto;
    /**
     * Web Crypto methods called by the page, see {@link trackWebCrypto}.
     */
    var webCryptoCalls: Set<string>;
}

const nodeModules = new Set([...builtinModules, ...builtinModules.map(name => `node:${name}`)]);

/**
 * Starts a browser: on the Playwright server at `PW_TEST_CONNECT_WS_ENDPOINT` when there is one (CI runs one, with
 * the browsers and their system libraries), else here.
 *
 * @param browserType - browser to start
 * @returns the browser
 */
const launch = async (browserType: BrowserType): Promise<Browser> => {
    // Set by Dagger, which runs the server. Node's `process`: this file's globals are the browser's, for what runs
    // in the page
    // eslint-disable-next-line n/no-process-env -- Set by Dagger, to use its Playwright service
    const endpoint = process.env.PW_TEST_CONNECT_WS_ENDPOINT;
    return endpoint === undefined ? browserType.launch() : browserType.connect(endpoint);
};

/**
 * Bundles iso-crypto as a browser app would, failing on any import of a Node.js module.
 *
 * @returns bundled script, which assigns iso-crypto to `isoCrypto`
 */
const bundleForBrowser = async (): Promise<string> => {
    const output = (await build({
        configFile: false,
        logLevel: 'silent',
        plugins: [
            {
                name: 'no-node-modules',
                enforce: 'pre',
                resolveId(id, importer = 'the entry') {
                    if (nodeModules.has(id)) {
                        this.error(`Browser build imports Node.js module ${id} from ${importer}`);
                    }
                },
            },
        ],
        build: {
            write: false,
            minify: false,
            lib: {
                // eslint-disable-next-line unicorn/no-missing-local-resource -- Compiled from `entry.ts` alongside this file
                entry: fileURLToPath(new URL('../data/entry.js', import.meta.url)),
                formats: ['iife'],
                name: 'isoCrypto',
            },
        },
    })) as Rolldown.RolldownOutput[];

    return output[0]!.output[0].code;
};

/**
 * Runs in the page before any of its scripts. Records each Web Crypto method called.
 */
const trackWebCrypto = (): void => {
    // eslint-disable-next-line unicorn/no-global-object-property-assignment -- Read back from the page by `webCryptoCalls`
    globalThis.webCryptoCalls = new Set();

    const track = (proto: object, prefix: string): void => {
        const descriptors = Object.entries(Object.getOwnPropertyDescriptors(proto));
        for (const [name, descriptor] of descriptors) {
            // Read descriptors, as reading an accessor (e.g. `subtle`) on the prototype throws
            const value: unknown = descriptor.value;
            if (name !== 'constructor' && typeof value === 'function') {
                Reflect.set(proto, name, function (this: unknown, ...args: unknown[]): unknown {
                    globalThis.webCryptoCalls.add(`${prefix}.${name}`);
                    const result: unknown = Reflect.apply(value, this, args);
                    return result;
                });
            }
        }
    };
    track(Crypto.prototype, 'crypto');
    track(SubtleCrypto.prototype, 'crypto.subtle');
};

/**
 * Web Crypto is only available in a secure context, so the page is served from an `https` origin,
 * intercepted before it reaches the network.
 */
const origin = 'https://iso-crypto.test/';

/**
 * Opens a page with the bundle loaded.
 *
 * @param browser - browser to open the page in
 * @param code - bundled script
 * @returns page, with iso-crypto as `isoCrypto`
 */
const openPage = async (browser: Browser, code: string): Promise<Page> => {
    const page = await browser.newPage();
    await page.route(origin, async route =>
        route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    );
    await page.addInitScript(trackWebCrypto);
    await page.goto(origin);
    await page.addScriptTag({ content: code });
    return page;
};

const webCryptoCalls = async (page: Page): Promise<string[]> =>
    page.evaluate(() => [...globalThis.webCryptoCalls]);

const hex = (bytes: Parameters<typeof NodeIsoCrypto.encode>[0]): string =>
    NodeIsoCrypto.encode(bytes, 'hex');
const fromHex = (text: string): { text: string; encoding: 'hex' } => ({ text, encoding: 'hex' });

/**
 * AES key sizes the browser supports. Chromium's Web Crypto has no 192-bit keys.
 *
 * @param browserType - browser to check
 * @returns key sizes in bits
 */
const aesSizes = (browserType: BrowserType): readonly (128 | 192 | 256)[] =>
    browserType === chromium ? [128, 256] : [128, 192, 256];
const curves = ['p256', 'p384', 'p521'] as const;

/**
 * A failure, run in the browser and on Node.js. `run` is sent to the page as source, so it uses nothing but its
 * argument.
 */
type Failure = {
    name: string;
    error: 'IsoCryptoDecryptionError' | 'IsoCryptoInputError';
    run: (iso: typeof NodeIsoCrypto) => Promise<unknown>;
} & (
    | {
          /**
           * Found by iso-crypto itself, so there is no cause.
           */
          cause: null;
          /**
           * Name of the error iso-crypto 3 threw in the browser, which unsafe-legacy-errors throws.
           */
          legacy: string;
      }
    | {
          /**
           * Name of the browser's error, kept as the cause, which unsafe-legacy-errors throws.
           */
          cause: string;
      }
);

const failures: readonly Failure[] = [
    {
        name: 'Text with a lone surrogate',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash(`a${String.fromCodePoint(0xd800)}`),
    },
    {
        name: 'Bytes that are not UTF-8',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.encode(new Uint8Array([97, 255])),
    },
    {
        name: 'Invalid hex',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash({ text: 'zz', encoding: 'hex' }),
    },
    {
        name: 'Invalid base64',
        error: 'IsoCryptoInputError',
        cause: 'InvalidCharacterError',
        run: async iso => iso.hash({ text: 'a', encoding: 'base64' }),
    },
    {
        name: 'Base64 with too much padding',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash({ text: 'q8E==', encoding: 'base64' }),
    },
    {
        name: 'Base64 with leftover bits',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash({ text: 'q8F', encoding: 'base64url' }),
    },
    {
        name: 'Hex of odd length',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash({ text: 'abc', encoding: 'hex' }),
    },
    {
        name: 'Loose base64 to encode with',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.encode('data', 'unsafe-loose-base64' as never),
    },
    {
        name: 'Encrypted text that is not hex',
        error: 'IsoCryptoDecryptionError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.decrypt({
                encrypted: { text: 'zz', encoding: 'hex' },
                iv: new Uint8Array(12),
                secret: 'secret',
            }),
    },
    {
        name: 'A sealed message with too much padding',
        error: 'IsoCryptoDecryptionError',
        cause: null,
        legacy: 'IsoCryptoDecryptionError',
        run: async iso =>
            iso.open({
                sealed: { text: 'q8E==', encoding: 'base64' },
                privateKey: Uint8Array.from({ length: 32 }, () => 1),
            }),
    },
    {
        name: 'Additional data outside GCM',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.encrypt(
                { data: 'data', secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'CBC' }, additionalData: 'id' }
            ),
    },
    {
        name: 'A key size that is not a multiple of 8',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, { iterations: 1, size: 12 }),
    },
    {
        name: 'An HKDF key longer than 255 blocks of its hash',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, { algorithm: 'HKDF', size: 65_288 }),
    },
    {
        name: 'More PBKDF2 iterations than node:crypto runs',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, { iterations: 2_147_483_648 }),
    },
    {
        name: 'A negative number of random bytes',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.randomBytes(-1),
    },
    {
        name: 'A fraction of a random byte',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.randomBytes(4.5),
    },
    {
        name: 'A CBC IV of the wrong size',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso =>
            iso.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(8), secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'CBC' } }
            ),
    },
    {
        name: 'A CTR IV of the wrong size',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso =>
            iso.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(12), secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'CTR' } }
            ),
    },
    {
        name: 'An empty GCM IV',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso =>
            iso.decrypt({ encrypted: new Uint8Array(32), iv: new Uint8Array(0), secret: 'secret' }),
    },
    {
        name: 'A raw GCM key of the wrong size',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso =>
            iso.encrypt({ data: 'data', secret: new Uint8Array(16) }, { hash: 'raw' }),
    },
    {
        name: 'A raw CTR key of the wrong size',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso =>
            iso.encrypt(
                { data: 'data', secret: new Uint8Array(16) },
                { encryption: { cipher: 'AES', size: 256, mode: 'CTR' }, hash: 'raw' }
            ),
    },
    {
        name: 'An empty secret for encryption',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.encrypt({ data: 'data', secret: '' }),
    },
    {
        name: 'An empty secret for key derivation',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.deriveKey({ secret: '', salt: 'salt' }, { algorithm: 'HKDF' }),
    },
    {
        name: 'An empty HMAC secret',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.hmac({ data: 'data', secret: '' }),
    },
    {
        name: 'A private key of 0',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.generateEccPublicKey(new Uint8Array(32)),
    },
    {
        name: 'A compressed public key off the curve',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso =>
            iso.eccEncrypt({
                data: 'data',
                privateKey: new Uint8Array([7]),
                publicKey: { text: `02${'1'.padStart(64, '0')}`, encoding: 'hex' },
            }),
    },
    {
        name: 'An uncompressed public key off the curve',
        error: 'IsoCryptoInputError',
        // Checked by iso-crypto before Web Crypto sees the key
        cause: null,
        legacy: 'DataError',
        run: async iso =>
            iso.eccEncrypt({
                data: 'data',
                privateKey: new Uint8Array([7]),
                publicKey: { text: `04${'1'.padStart(128, '0')}`, encoding: 'hex' },
            }),
    },
    {
        name: 'An unknown hash name',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash('data', { algorithm: 'MD5' } as never),
    },
    {
        name: 'An HMAC hash of raw',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hmac({ data: 'data', secret: 'secret' }, { hash: 'raw' as never }),
    },
    {
        name: 'A key derivation hash of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.deriveKey(
                { secret: 'secret', salt: 'salt' },
                { hash: null as never, iterations: 1 }
            ),
    },
    {
        name: 'HKDF info of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.deriveKey(
                { secret: 'secret', salt: 'salt' },
                { algorithm: 'HKDF', info: null as never }
            ),
    },
    {
        name: 'Key derivation info with PBKDF2',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, {
                info: 'a',
                iterations: 1,
            } as never),
    },
    {
        name: 'Key derivation iterations with HKDF',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, {
                algorithm: 'HKDF',
                iterations: 1,
            } as never),
    },
    {
        name: 'Key derivation without options',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.deriveKey({ secret: 'secret', salt: 'salt' }, undefined as never),
    },
    {
        name: 'An unknown key derivation algorithm',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.deriveKey({ secret: 'secret', salt: 'salt' }, { algorithm: 'scrypt' as never }),
    },
    {
        name: 'An unknown encryption mode',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.encrypt(
                { data: 'data', secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'ECB' } as never }
            ),
    },
    {
        name: 'A 192-bit GCM key',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.decrypt(
                { encrypted: new Uint8Array(32), iv: new Uint8Array(12), secret: 'secret' },
                { encryption: { cipher: 'AES', size: 192, mode: 'GCM' } as never }
            ),
    },
    {
        name: 'An unknown curve',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.generateEccPrivateKey('secp256k1' as never),
    },
    {
        name: 'An unknown encoding',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.encode('data', 'binary' as never),
    },
    {
        name: 'Text with an unknown encoding',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash({ text: 'data', encoding: 'latin1' } as never),
    },
    {
        name: 'A number of random bytes that is not a number',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'RangeError',
        run: async iso => iso.randomBytes('16' as never),
    },
    {
        name: 'Params of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hmac(null as never),
    },
    {
        name: 'Options of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.encrypt({ data: 'data', secret: 'secret' }, null as never),
    },
    {
        name: 'Key derivation options of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.deriveKey({ secret: 'secret', salt: 'salt' }, null as never),
    },
    {
        name: 'Options of an array',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.encrypt({ data: 'data', secret: 'secret' }, [] as never),
    },
    {
        name: 'An object to decode of an array',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.decodeObject(['aa'] as never, 'hex'),
    },
    {
        name: 'An object to decode of null',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.decodeObject(null as never),
    },
    {
        // Shared WebAssembly memory is a SharedArrayBuffer on any page, where the global `SharedArrayBuffer` is only
        // defined on cross-origin isolated pages, which this one isn't
        name: 'Bytes backed by a SharedArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => {
            const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
            return iso.hash(new Uint8Array(memory.buffer, 0, 4));
        },
    },
    {
        name: 'Bytes to encode backed by a SharedArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => {
            const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
            return iso.encode(new Uint8Array(memory.buffer, 0, 4));
        },
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer that names itself an ArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => {
            const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
            // Shared memory's buffer is frozen, so the tag it inherits is changed for the call, then restored
            const prototype = Object.getPrototypeOf(memory.buffer) as object;
            const tag = Object.getOwnPropertyDescriptor(prototype, Symbol.toStringTag)!;
            Object.defineProperty(prototype, Symbol.toStringTag, {
                configurable: true,
                value: 'ArrayBuffer',
            });
            try {
                return await iso.hash(new Uint8Array(memory.buffer, 0, 4));
            } finally {
                Object.defineProperty(prototype, Symbol.toStringTag, tag);
            }
        },
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer, with a buffer property of their own',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => {
            const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
            const bytes = new Uint8Array(memory.buffer, 0, 4);
            Object.defineProperty(bytes, 'buffer', { value: new ArrayBuffer(4) });
            return iso.hash(bytes);
        },
    },
    {
        // Web Crypto refuses them too, with its own `TypeError`
        name: 'Bytes backed by a resizable ArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => iso.hash(new Uint8Array(new ArrayBuffer(4, { maxByteLength: 8 }))),
    },
    {
        name: 'Bytes to encode backed by a resizable ArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso =>
            iso.encode(new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }), 0, 4)),
    },
    {
        name: 'Bytes backed by a detached ArrayBuffer',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'TypeError',
        run: async iso => {
            const bytes = new Uint8Array(4);
            structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
            return iso.hash(bytes);
        },
    },
    {
        name: 'A public key in hybrid form',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => {
            const publicKey = iso.decompressEccPublicKey(
                iso.generateEccPublicKey(new Uint8Array([8]))
            );
            // The hybrid prefix, 06 or 07 by the parity of y, in place of the uncompressed 04
            publicKey[0] = 6 + (publicKey.at(-1)! % 2);
            return iso.eccEncrypt({ data: 'data', privateKey: new Uint8Array([7]), publicKey });
        },
    },
    {
        name: 'A public key in hybrid form that is not a point on the curve',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => {
            const x = iso.generateEccPublicKey(new Uint8Array([8])).subarray(1);
            // No point (x, 0) is on the curve
            const publicKey = new Uint8Array([6, ...x, ...new Uint8Array(x.length)]);
            return iso.eccDecrypt({
                publicKey,
                privateKey: new Uint8Array([7]),
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
            });
        },
    },
    {
        name: 'A public key in hybrid form to compress',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => {
            const publicKey = iso.decompressEccPublicKey(
                iso.generateEccPublicKey(new Uint8Array([8]))
            );
            publicKey[0] = 6 + (publicKey.at(-1)! % 2);
            return iso.compressEccPublicKey(publicKey);
        },
    },
    {
        name: 'A public key in hybrid form, with a byteLength of its own',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => {
            const publicKey = iso.decompressEccPublicKey(
                iso.generateEccPublicKey(new Uint8Array([8]))
            );
            publicKey[0] = 6 + (publicKey.at(-1)! % 2);
            Object.defineProperty(publicKey, 'byteLength', { value: 64 });
            return iso.eccEncrypt({ data: 'data', privateKey: new Uint8Array([7]), publicKey });
        },
    },
    {
        name: 'An uncompressed public key off the curve, with a byteLength of its own',
        error: 'IsoCryptoInputError',
        // Checked by iso-crypto before Web Crypto sees the key, however long the key claims to be
        cause: null,
        legacy: 'DataError',
        run: async iso => {
            const x = iso.generateEccPublicKey(new Uint8Array([8])).subarray(1);
            // No point (x, 0) is on the curve
            const publicKey = new Uint8Array([4, ...x, ...new Uint8Array(x.length)]);
            Object.defineProperty(publicKey, 'byteLength', { value: 64 });
            return iso.eccEncrypt({ data: 'data', privateKey: new Uint8Array([7]), publicKey });
        },
    },
    {
        name: 'An uncompressed public key with a damaged last byte, to compress',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => {
            const publicKey = iso.decompressEccPublicKey(
                iso.generateEccPublicKey(new Uint8Array([8]))
            );
            // The same parity, so it would compress to the original key
            publicKey[64] = (publicKey[64]! + 2) % 256;
            return iso.compressEccPublicKey(publicKey);
        },
    },
    {
        name: 'A public key of neither length, to compress',
        error: 'IsoCryptoInputError',
        cause: null,
        legacy: 'Error',
        run: async iso => iso.compressEccPublicKey(new Uint8Array(70)),
    },
    {
        name: 'A public key with the uncompressed prefix and the wrong length',
        error: 'IsoCryptoInputError',
        // Checked by iso-crypto before Web Crypto sees the key
        cause: null,
        legacy: 'Error',
        run: async iso =>
            iso.eccEncrypt({
                data: 'data',
                privateKey: new Uint8Array([7]),
                publicKey: new Uint8Array([4, ...new Uint8Array(40)]),
            }),
    },
    {
        name: 'Tampered GCM content',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso => {
            const { encrypted, iv } = await iso.encrypt({ data: 'data', secret: 'secret' });
            encrypted[0] = encrypted[0] === 0 ? 1 : 0;
            return iso.decrypt({ encrypted, iv, secret: 'secret' });
        },
    },
    {
        name: 'The wrong GCM secret',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso => {
            const encrypted = await iso.encrypt({ data: 'data', secret: 'secret' });
            return iso.decrypt({ ...encrypted, secret: 'wrong' });
        },
    },
    {
        name: 'The wrong ECDH key',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso => {
            const privateKey = new Uint8Array([7]);
            const encrypted = await iso.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: iso.generateEccPublicKey(new Uint8Array([8])),
            });
            return iso.eccDecrypt({ ...encrypted, privateKey });
        },
    },
    {
        name: 'GCM content shorter than its tag',
        error: 'IsoCryptoDecryptionError',
        cause: null,
        legacy: 'OperationError',
        run: async iso =>
            iso.decrypt({
                encrypted: new Uint8Array(15),
                iv: new Uint8Array(12),
                secret: 'secret',
            }),
    },
    {
        name: 'CBC content with invalid padding',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso =>
            iso.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(16), secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'CBC' } }
            ),
    },
    {
        name: 'CBC content that is not whole blocks',
        error: 'IsoCryptoDecryptionError',
        cause: 'OperationError',
        run: async iso =>
            iso.decrypt(
                { encrypted: new Uint8Array(17), iv: new Uint8Array(16), secret: 'secret' },
                { encryption: { cipher: 'AES', size: 256, mode: 'CBC' } }
            ),
    },
];

/**
 * What a failure throws, and what it throws with `iso-crypto/unsafe-legacy-errors`. Sent to the page as source, so it
 * uses nothing but its arguments.
 *
 * @param iso - iso-crypto, of the browser or Node.js build
 * @param run - runs the failing call against the API it is given
 * @returns the error, its classes and cause, and the error iso-crypto 3 threw
 */
const describeFailure = async (iso: IsoCrypto, run: Failure['run']) => {
    const caught = async (api: typeof NodeIsoCrypto): Promise<Error | null> => {
        try {
            await run(api);
            return null;
        } catch (error) {
            return error as Error;
        }
    };
    const [error, legacy] = await Promise.all([caught(iso), caught(iso.unsafeLegacyErrors)]);
    const cause = error?.cause as Error | undefined;
    return {
        name: error?.name,
        message: error?.message,
        classes: [iso.IsoCryptoError, iso.IsoCryptoDecryptionError, iso.IsoCryptoInputError].map(
            errorClass => error instanceof errorClass
        ),
        cause: cause && { name: cause.name, message: cause.message },
        legacy: legacy && { name: legacy.name, message: legacy.message },
    };
};
type FailureDescription = Awaited<ReturnType<typeof describeFailure>>;

/**
 * Describes a failure in the page, by sending both functions as source.
 *
 * @param page - page with the bundle loaded
 * @param run - runs the failing call against the API it is given
 * @returns what it throws in the browser
 */
const inPage = async (page: Page, run: Failure['run']): Promise<FailureDescription> =>
    page.evaluate<FailureDescription>(
        `(${describeFailure.toString()})(globalThis.isoCrypto, ${run.toString()})`
    );

/**
 * Calls with inputs and options whose properties give one value the first time they are read, and another after, as
 * a getter can. Sent to the page as source, so it uses nothing but its argument.
 *
 * @param iso - iso-crypto, of the browser or Node.js build
 * @returns what each call returns, as hex
 */
const readOnce = async (iso: typeof NodeIsoCrypto): Promise<string[]> => {
    const changing = (properties: object, key: string, first: unknown, then: unknown): never => {
        let isRead = false;
        return Object.defineProperty({ ...properties }, key, {
            enumerable: true,
            get: () => {
                const value = isRead ? then : first;
                isRead = true;
                return value;
            },
        }) as never;
    };
    const bytes = new Uint8Array([1, 2]);
    return [
        iso.encode(iso.decode(changing({ encoding: 'raw' }, 'text', bytes, 'text')), 'hex'),
        iso.encode(await iso.hash(bytes, changing({ algorithm: 'SHA2' }, 'size', 256, 512)), 'hex'),
        iso.encode(
            await iso.deriveKey(
                { secret: 'secret', salt: 'salt' },
                changing({ iterations: 1 }, 'algorithm', undefined, 'ECDH')
            ),
            'hex'
        ),
        iso.encode(
            await iso.deriveKey(
                { secret: 'secret', salt: 'salt' },
                changing({ iterations: 1 }, 'algorithm', 'PBKDF2', 'HKDF')
            ),
            'hex'
        ),
    ];
};

/**
 * UTF-8 in and out, valid or not, and loose base64. Sent to the page as source, so it uses nothing but its argument.
 *
 * @param iso - iso-crypto, of the browser or Node.js build
 * @returns text, and bytes as hex
 */
const useText = async (iso: typeof NodeIsoCrypto): Promise<string[]> => {
    const byteOrderMark = String.fromCodePoint(0xfeff);
    // An emoji cut in half
    const cutText = {
        text: `Party ${String.fromCodePoint(0xd83c)}`,
        encoding: 'unsafe-lossy-utf8',
    } as const;
    try {
        // Ends in the middle of a character, which a decoder could keep for the next call
        iso.encode(new Uint8Array([0xe2, 0x82]));
        return ['did not throw'];
    } catch {
        return [
            iso.encode(new Uint8Array([97])),
            iso.encode(iso.decode(`${byteOrderMark}a${byteOrderMark}`)),
            iso.encode(new Uint8Array([0xef, 0xbb, 0xbf, 97, 0xe2, 0x82, 98]), 'unsafe-lossy-utf8'),
            iso.encode(cutText),
            iso.encode(await iso.hash(cutText), 'hex'),
            iso.encode({ text: 'q8F===', encoding: 'unsafe-loose-base64' }, 'hex'),
            iso.encode({ text: 'abc', encoding: 'unsafe-loose-hex' }, 'hex'),
        ];
    }
};

/**
 * What iso-crypto 4.1.0 encrypted with a password and with a key that are now refused, which the unsafe encodings
 * read. Sent to the page as source, so it uses nothing but its argument.
 *
 * @param iso - iso-crypto, of the browser or Node.js build
 * @returns decrypted text
 */
const decryptFrom4 = async (iso: typeof NodeIsoCrypto): Promise<string[]> => {
    const decrypted = await Promise.all([
        iso.decrypt({
            encrypted: {
                text: '2ce172c459573be27c72e75c94fb36d8aa108cb4a92b17f2f8dfb5cb9e54c63d397e',
                encoding: 'hex',
            },
            iv: { text: 'f0b15a01db55fbf1df269ed2', encoding: 'hex' },
            secret: {
                text: `correct ${String.fromCodePoint(0xd800)} horse`,
                encoding: 'unsafe-lossy-utf8',
            },
        }),
        iso.decrypt(
            {
                encrypted: {
                    text: '12686805fb4e1ca28c8ce827e8a53b7eabd0f5d5d9dbeeba80f21625064bb2607f38',
                    encoding: 'hex',
                },
                iv: { text: '3939d9c2b4c4ddc1050d8cdc', encoding: 'hex' },
                secret: {
                    text: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dx==',
                    encoding: 'unsafe-loose-base64',
                },
            },
            { hash: 'raw' }
        ),
        iso.decrypt(
            {
                encrypted: {
                    text: 'af449ed4f23cf69605100c726892db87e8871c9b481a60f2bbf9b5a774d87cfd',
                    encoding: 'hex',
                },
                iv: { text: 'e0c25b6ccc517aef59b258eb747e68ec', encoding: 'hex' },
                secret: 'secret',
            },
            {
                encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
                hash: { algorithm: 'SHA1' },
                unsafeFitKey: true,
            }
        ),
        iso.decrypt(
            {
                encrypted: { text: '60b7fd642ed646d94f59557d28d3c2efc151', encoding: 'hex' },
                iv: { text: '6377bc6780a79428a0d46aecd566c8db', encoding: 'hex' },
                secret: new Uint8Array([7]),
            },
            {
                encryption: { cipher: 'AES', size: 256, mode: 'CTR' },
                hash: 'raw',
                unsafeFitKey: true,
            }
        ),
        iso.decrypt(
            {
                encrypted: {
                    text: 'e256b7b9f16e3507b66311aa60c80d3bb4768cde3cc9081d61d6de4a642a332cfbc0',
                    encoding: 'hex',
                },
                iv: { text: '6170c9ce4d4c20b72b71b3fc', encoding: 'hex' },
                secret: '',
            },
            { unsafeEmptySecret: true }
        ),
    ]);
    return decrypted.map(bytes => iso.encode(bytes));
};

/**
 * Outputs that aren't a plain `Uint8Array` on memory of their own. Sent to the page as source, so it uses nothing but
 * its argument.
 *
 * @param iso - an entry point of iso-crypto
 * @returns where each such output is in the list below, so none when all are plain
 */
const otherOutputs = async (iso: typeof NodeIsoCrypto): Promise<number[]> => {
    const memory = new Uint8Array([1, 2, 3, 4]);
    // Not all of its memory
    const data = memory.subarray(1, 3);
    const secret = new Uint8Array(32);
    const privateKey = new Uint8Array([7]);
    const publicKey = iso.generateEccPublicKey(privateKey);
    const sealed = await iso.seal({ data, publicKey });
    const outputs = [
        iso.decode(data),
        iso.decode({ text: data, encoding: 'raw' }),
        iso.decode('text \u{20AC}'),
        iso.decode({ text: 'abcd', encoding: 'hex' }),
        iso.decode({ text: 'q8E=', encoding: 'base64' }),
        ...Object.values(await iso.encrypt({ data, secret })),
        ...Object.values(await iso.eccEncrypt({ data, privateKey, publicKey })),
        await iso.hash(data, 'raw'),
        await iso.hash(data),
        await iso.hmac({ data, secret }),
        await iso.randomBytes(16),
        await iso.deriveKey({ secret, salt: '' }, { algorithm: 'HKDF' }),
        await iso.deriveKey({ secret, salt: '' }, { iterations: 1 }),
        await iso.generateEccPrivateKey(),
        publicKey,
        iso.compressEccPublicKey(publicKey),
        iso.decompressEccPublicKey(publicKey),
        iso.compressEccPublicKey(iso.decompressEccPublicKey(publicKey)),
        sealed,
        await iso.open({ sealed, privateKey }),
        await iso.generateEd25519PrivateKey(),
        await iso.generateEd25519PublicKey(secret),
        await iso.signEd25519({ data, privateKey: secret }),
    ];
    return outputs
        .filter(
            bytes =>
                Object.getPrototypeOf(bytes) !== Uint8Array.prototype ||
                bytes.byteLength !== bytes.buffer.byteLength
        )
        .map(bytes => outputs.indexOf(bytes));
};

/**
 * Sealed messages that don't open: one changed past its ephemeral key, which the platform refuses, and others
 * iso-crypto refuses itself. Sent to the page as source, like `failures`.
 */
const sealedFailures: readonly Failure['run'][] = [
    async iso => {
        const privateKey = new Uint8Array([7]);
        const publicKey = iso.generateEccPublicKey(privateKey);
        const sealed = await iso.seal({ data: 'data', publicKey });
        sealed[70] = 255 - sealed[70]!;
        return iso.open({ sealed, privateKey });
    },
    async iso => {
        const privateKey = new Uint8Array([7]);
        const publicKey = iso.generateEccPublicKey(privateKey);
        const sealed = await iso.seal({ data: 'data', publicKey });
        // The ephemeral key's y coordinate
        sealed[40] = 255 - sealed[40]!;
        return iso.open({ sealed, privateKey });
    },
    async iso => iso.open({ sealed: new Uint8Array([2]), privateKey: new Uint8Array([7]) }),
    async iso => iso.open({ sealed: new Uint8Array([1]), privateKey: new Uint8Array([7]) }),
];

/**
 * Cases that Ed25519 implementations disagree on: small-order keys and points, points not written the one way RFC 8032
 * writes them, and an S out of range.
 *
 * @see {@link https://github.com/novifinancial/ed25519-speccheck/blob/65519336fda78a3d016e947df6d82848aca0c9da/cases.json}
 */
const speccheck = [
    {
        data: '8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6',
        publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
        signature:
            'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000',
    },
    {
        data: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79',
        publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
        signature:
            'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
    {
        data: 'aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e',
    },
    {
        data: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009',
    },
    {
        data: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09',
    },
    {
        data: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405',
    },
    {
        data: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40',
        publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623',
        signature:
            'e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514',
    },
    {
        data: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40',
        publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623',
        signature:
            '8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22',
    },
    {
        data: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f',
    },
    {
        data: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908',
    },
    {
        data: 'e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b',
        publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        signature:
            'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
    {
        data: '39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f',
        publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        signature:
            'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
] as const;

const nodeIsoCrypto: IsoCrypto = {
    ...NodeIsoCrypto,
    unsafeBufferOutputs: NodeBufferOutputs,
    unsafeLegacyErrors: NodeLegacy,
};

suite('iso-crypto in the browser', () => {
    const withBundle = before(async function (this: Context) {
        this.timeout(30_000);
        return { code: await bundleForBrowser() };
    });

    for (const browserType of [chromium, firefox, webkit] as BrowserType[]) {
        suite(browserType.name(), () => {
            const sizes = aesSizes(browserType);
            const encryptions: NodeIsoCrypto.Encryption[] = [
                ...(['CBC', 'CTR'] as const).flatMap(mode =>
                    sizes.map(size => ({ cipher: 'AES', size, mode }) as const)
                ),
                // GCM has no 192-bit keys
                ...([128, 256] as const).map(
                    size => ({ size, cipher: 'AES', mode: 'GCM' }) as const
                ),
            ];

            const withBrowser = withBundle.before(async function (this: Context) {
                this.timeout(30_000);
                return { browser: await launch(browserType) };
            });
            withBrowser.after(async ({ browser }) => {
                // Missing when launching failed, which would otherwise be reported twice
                await (browser as Browser | undefined)?.close();
            });

            const withPage = withBrowser.beforeEach(async ({ browser, code }) => ({
                page: await openPage(browser, code),
            }));
            withPage.afterEach(async ({ page }) => page.close());

            for (const failure of failures) {
                const inBrowser = withPage.beforeEach(async ({ page }) => ({
                    browserFailure: await inPage(page, failure.run),
                    nodeFailure: await describeFailure(nodeIsoCrypto, failure.run),
                }));

                suite(failure.name, () => {
                    inBrowser.test(
                        `Throws ${failure.error}, as Node.js does`,
                        ({ browserFailure, nodeFailure }) => {
                            expect(browserFailure.name).to.equal(failure.error);
                            expect(browserFailure.classes).to.deep.equal(nodeFailure.classes);
                            expect([browserFailure.name, browserFailure.message]).to.deep.equal([
                                nodeFailure.name,
                                nodeFailure.message,
                            ]);
                        }
                    );

                    if (failure.cause === null) {
                        inBrowser.test(
                            "Has no cause, and iso-crypto 3's error with unsafe-legacy-errors",
                            ({ browserFailure }) => {
                                expect(browserFailure.cause).to.equal(undefined);
                                expect(browserFailure.legacy?.name).to.equal(failure.legacy);
                            }
                        );
                    } else {
                        inBrowser.test(
                            `Has the browser's ${failure.cause} as the cause, thrown by unsafe-legacy-errors`,
                            ({ browserFailure }) => {
                                expect(browserFailure.cause?.name).to.equal(failure.cause);
                                expect(browserFailure.legacy).to.deep.equal(browserFailure.cause);
                            }
                        );
                    }
                });
            }

            withPage.test(
                'Has no global SharedArrayBuffer, as the page is not cross-origin isolated',
                async ({ page }) => {
                    // So refusing shared bytes, above, needs no global `SharedArrayBuffer`
                    expect(
                        await page.evaluate(() => [
                            globalThis.crossOriginIsolated,
                            typeof SharedArrayBuffer,
                        ])
                    ).to.deep.equal([false, 'undefined']);
                }
            );

            withPage.test('Reads bytes from an iframe, as Node.js does', async ({ page }) => {
                const inBrowser = await page.evaluate(async () => {
                    const { document, isoCrypto: iso } = globalThis;
                    const frame = document.createElement('iframe');
                    document.body.append(frame);
                    // `Uint8Array` of the iframe's realm, which isn't `instanceof` the page's
                    const foreignUint8Array = (frame.contentWindow as unknown as typeof globalThis)
                        .Uint8Array;
                    const bytes = foreignUint8Array.from([1, 2, 3]);
                    const encrypted = await iso.encrypt({
                        data: bytes,
                        secret: foreignUint8Array.from([8]),
                    });
                    const decrypted = await iso.decrypt({
                        encrypted: foreignUint8Array.from(encrypted.encrypted),
                        iv: foreignUint8Array.from(encrypted.iv),
                        secret: new Uint8Array([8]),
                    });
                    return {
                        isForeign: !(bytes instanceof Uint8Array),
                        encoded: iso.encode(bytes, 'hex'),
                        hashed: iso.encode(await iso.hash(bytes), 'hex'),
                        decrypted: iso.encode(decrypted, 'hex'),
                        publicKey: iso.encode(
                            iso.generateEccPublicKey(foreignUint8Array.from([7])),
                            'hex'
                        ),
                    };
                });

                expect(inBrowser).to.deep.equal({
                    isForeign: true,
                    encoded: '010203',
                    hashed: hex(await NodeIsoCrypto.hash(new Uint8Array([1, 2, 3]))),
                    decrypted: '010203',
                    publicKey: hex(NodeIsoCrypto.generateEccPublicKey(new Uint8Array([7]))),
                });
            });

            withPage.test(
                'Reads bytes backed by an ArrayBuffer that names itself a SharedArrayBuffer',
                async ({ page }) => {
                    const hashed = await page.evaluate(async () => {
                        const { isoCrypto: iso } = globalThis;
                        const buffer = new ArrayBuffer(2);
                        Object.defineProperty(buffer, Symbol.toStringTag, {
                            value: 'SharedArrayBuffer',
                        });
                        return iso.encode(await iso.hash(new Uint8Array(buffer)), 'hex');
                    });

                    expect(hashed).to.equal(hex(await NodeIsoCrypto.hash(new Uint8Array(2))));
                }
            );

            withPage.test(
                'Reads each property of an input or option once, as Node.js does',
                async ({ page }) => {
                    const inBrowser = await page.evaluate<string[]>(
                        `(${readOnce.toString()})(globalThis.isoCrypto)`
                    );
                    const pbkdf2 = hex(
                        await NodeIsoCrypto.deriveKey(
                            { secret: 'secret', salt: 'salt' },
                            { iterations: 1 }
                        )
                    );

                    expect(inBrowser).to.deep.equal(await readOnce(NodeIsoCrypto));
                    expect(inBrowser).to.deep.equal([
                        '0102',
                        hex(await NodeIsoCrypto.hash(new Uint8Array([1, 2]))),
                        pbkdf2,
                        pbkdf2,
                    ]);
                }
            );

            withPage.test('Reads and writes text as Node.js does', async ({ page }) => {
                const inBrowser = await page.evaluate<string[]>(
                    `(${useText.toString()})(globalThis.isoCrypto)`
                );

                expect(inBrowser).to.deep.equal(await useText(NodeIsoCrypto));
                expect(inBrowser).to.deep.equal([
                    'a',
                    '\u{FEFF}a\u{FEFF}',
                    '\u{FEFF}a\u{FFFD}b',
                    // As iso-crypto 4.1.0 read them
                    'Party \u{FFFD}',
                    '4fa95352ead0e2929ee39007fd4a09f4355a7945bf701026c5e1eddb01f72fb6',
                    'abc1',
                    '0abc',
                ]);
            });

            withPage.test(
                'Decrypts what 4.1.0 encrypted with secrets that now need an unsafe encoding or option',
                async ({ page }) => {
                    const inBrowser = await page.evaluate<string[]>(
                        `(${decryptFrom4.toString()})(globalThis.isoCrypto)`
                    );

                    expect(inBrowser).to.have.length(5);
                    expect(new Set(inBrowser)).to.deep.equal(new Set(['This is my message']));
                    expect(await decryptFrom4(NodeIsoCrypto)).to.deep.equal(inBrowser);
                }
            );

            withPage.test(
                'Every output is a plain Uint8Array on memory of its own, from every entry point',
                async ({ page }) => {
                    for (const iso of [
                        'isoCrypto',
                        'isoCrypto.unsafeBufferOutputs',
                        'isoCrypto.unsafeLegacyErrors',
                    ]) {
                        expect(
                            await page.evaluate<number[]>(
                                `(${otherOutputs.toString()})(globalThis.${iso})`
                            ),
                            iso
                        ).to.deep.equal([]);
                    }

                    // As on Node.js, but for the entry point that gives `Buffer`s there
                    expect(await otherOutputs(NodeIsoCrypto)).to.deep.equal([]);
                    expect(await otherOutputs(NodeBufferOutputs)).not.to.deep.equal([]);
                }
            );

            withPage.test('Random bytes come from Web Crypto', async ({ page }) => {
                // Beyond the 65,536 byte limit of a single `getRandomValues` call
                const length = await page.evaluate(async () => {
                    const bytes = await globalThis.isoCrypto.randomBytes(100_000);
                    return bytes.length;
                });

                expect(length).to.equal(100_000);
                expect(await webCryptoCalls(page)).to.include('crypto.getRandomValues');
            });

            withPage.test('Encodes large input as base64', async ({ page }) => {
                const bytes = Uint8Array.from({ length: 1_000_000 }, (_, i) => i);
                const encoded = await page.evaluate(
                    input =>
                        globalThis.isoCrypto.encode({ text: input, encoding: 'hex' }, 'base64'),
                    hex(bytes)
                );

                expect(encoded).to.equal(NodeIsoCrypto.encode(bytes, 'base64'));
            });

            withPage.test('Hashes with Web Crypto, matching Node.js', async ({ page }) => {
                for (const algorithm of [
                    { algorithm: 'SHA1' },
                    { algorithm: 'SHA2', size: 256 },
                    { algorithm: 'SHA2', size: 384 },
                    { algorithm: 'SHA2', size: 512 },
                ] as const) {
                    const hashed = await page.evaluate(
                        async input =>
                            globalThis.isoCrypto.encode(
                                await globalThis.isoCrypto.hash('This is my text', input),
                                'hex'
                            ),
                        algorithm
                    );

                    expect(hashed).to.equal(
                        hex(await NodeIsoCrypto.hash('This is my text', algorithm))
                    );
                }
                expect(await webCryptoCalls(page)).to.include('crypto.subtle.digest');
            });

            withPage.test('Encrypts and decrypts with Node.js, both ways', async ({ page }) => {
                const data = 'This is my message';
                const secret = 'Super duper secret password';

                for (const encryption of encryptions) {
                    const fromBrowser = await page.evaluate(
                        async input => {
                            const { encrypted, iv } = await globalThis.isoCrypto.encrypt(
                                { data: input.data, secret: input.secret },
                                { encryption: input.encryption }
                            );
                            return globalThis.isoCrypto.encodeObject({ encrypted, iv }, 'hex');
                        },
                        { data, secret, encryption }
                    );
                    const decrypted = await NodeIsoCrypto.decrypt(
                        {
                            encrypted: fromHex(fromBrowser.encrypted),
                            iv: fromHex(fromBrowser.iv),
                            secret,
                        },
                        { encryption }
                    );
                    expect(NodeIsoCrypto.encode(decrypted)).to.equal(data);

                    const fromNode = await NodeIsoCrypto.encrypt({ data, secret }, { encryption });
                    const decryptedInBrowser = await page.evaluate(
                        async input =>
                            globalThis.isoCrypto.encode(
                                await globalThis.isoCrypto.decrypt(
                                    {
                                        encrypted: { text: input.encrypted, encoding: 'hex' },
                                        iv: { text: input.iv, encoding: 'hex' },
                                        secret: input.secret,
                                    },
                                    { encryption: input.encryption }
                                )
                            ),
                        {
                            encrypted: hex(fromNode.encrypted),
                            iv: hex(fromNode.iv),
                            secret,
                            encryption,
                        }
                    );
                    expect(decryptedInBrowser).to.equal(data);
                }
                expect(await webCryptoCalls(page)).to.include.members([
                    'crypto.subtle.encrypt',
                    'crypto.subtle.decrypt',
                ]);
            });

            withPage.test(
                'CTR counter carries across all 128 bits, as in Node.js',
                async ({ page }) => {
                    const data = 'The counter overflows into the high bits of the block';
                    for (const size of sizes) {
                        const secret = Uint8Array.from({ length: size / 8 }, () => 7);
                        // Low 64 bits of the counter block are all ones, so the second block carries into the high bits
                        const iv = new Uint8Array(16);
                        iv.fill(0xff, 8);
                        const cipher = createCipheriv(`aes-${size}-ctr`, secret, iv);
                        const encrypted = new Uint8Array([
                            ...cipher.update(data),
                            ...cipher.final(),
                        ]);

                        const decrypted = await page.evaluate(
                            async input =>
                                globalThis.isoCrypto.encode(
                                    await globalThis.isoCrypto.decrypt(
                                        {
                                            encrypted: { text: input.encrypted, encoding: 'hex' },
                                            iv: { text: input.iv, encoding: 'hex' },
                                            secret: { text: input.secret, encoding: 'hex' },
                                        },
                                        {
                                            encryption: {
                                                size: input.size,
                                                cipher: 'AES',
                                                mode: 'CTR',
                                            },
                                            hash: 'raw',
                                        }
                                    )
                                ),
                            { encrypted: hex(encrypted), iv: hex(iv), secret: hex(secret), size }
                        );
                        expect(decrypted).to.equal(data);
                    }
                }
            );

            if (browserType === chromium) {
                withPage.test(
                    'Rejects AES-192, which Chromium does not support',
                    async ({ page }) => {
                        const failure = await inPage(page, async iso =>
                            iso.encrypt(
                                { data: 'data', secret: 'secret' },
                                { encryption: { cipher: 'AES', size: 192, mode: 'CBC' } }
                            )
                        );
                        expect(failure).to.deep.include({
                            name: 'IsoCryptoInputError',
                            message: "AES-192-CBC is not supported by this platform's Web Crypto",
                        });
                        expect(failure.cause?.name).to.equal('OperationError');
                        expect(failure.legacy).to.deep.equal(failure.cause);
                    }
                );
            }

            withPage.test(
                'Authenticates additional data, both ways with Node.js',
                async ({ page }) => {
                    const data = 'Balance: 100';
                    const secret = 'Bank vault';
                    const options = {
                        encryption: { cipher: 'AES', size: 256, mode: 'GCM' },
                        additionalData: 'account-1',
                    } as const;

                    const fromBrowser = await page.evaluate(
                        async input => {
                            const { encrypted, iv } = await globalThis.isoCrypto.encrypt(
                                { data: input.data, secret: input.secret },
                                input.options
                            );
                            return globalThis.isoCrypto.encodeObject({ encrypted, iv }, 'hex');
                        },
                        { data, secret, options }
                    );
                    const decrypted = await NodeIsoCrypto.decrypt(
                        {
                            encrypted: fromHex(fromBrowser.encrypted),
                            iv: fromHex(fromBrowser.iv),
                            secret,
                        },
                        options
                    );
                    expect(NodeIsoCrypto.encode(decrypted)).to.equal(data);

                    const fromNode = await NodeIsoCrypto.encrypt({ data, secret }, options);
                    const inBrowser = await page.evaluate(
                        async input => {
                            const params = {
                                encrypted: { text: input.encrypted, encoding: 'hex' },
                                iv: { text: input.iv, encoding: 'hex' },
                                secret: input.secret,
                            } as const;
                            const matching = globalThis.isoCrypto.encode(
                                await globalThis.isoCrypto.decrypt(params, input.options)
                            );
                            try {
                                await globalThis.isoCrypto.decrypt(params, {
                                    ...input.options,
                                    additionalData: 'account-2',
                                });
                                return { matching, rejectsOther: false };
                            } catch {
                                return { matching, rejectsOther: true };
                            }
                        },
                        {
                            encrypted: hex(fromNode.encrypted),
                            iv: hex(fromNode.iv),
                            secret,
                            options,
                        }
                    );
                    expect(inBrowser).to.deep.equal({ matching: data, rejectsOther: true });
                }
            );

            withPage.test('AES-GCM rejects tampering', async ({ page }) => {
                const isRejected = await page.evaluate(async () => {
                    const encryption = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
                    const secret = 'Holy Grail';
                    const { encrypted, iv } = await globalThis.isoCrypto.encrypt(
                        { data: 'Rosslyn Chapel', secret },
                        { encryption }
                    );
                    encrypted[0] = encrypted[0] === 0 ? 1 : 0;
                    try {
                        await globalThis.isoCrypto.decrypt(
                            { encrypted, iv, secret },
                            { encryption }
                        );
                        return false;
                    } catch {
                        return true;
                    }
                });

                expect(isRejected).to.equal(true);
            });

            withPage.test('ECC keys match Node.js', async ({ page }) => {
                for (const curve of curves) {
                    const privateKey = await NodeIsoCrypto.generateEccPrivateKey(curve);
                    const publicKey = NodeIsoCrypto.generateEccPublicKey(privateKey, curve);

                    const inBrowser = await page.evaluate(
                        async input => {
                            const iso = globalThis.isoCrypto;
                            const generated = await iso.generateEccPrivateKey(input.curve);
                            const derived = iso.generateEccPublicKey(
                                { text: input.privateKey, encoding: 'hex' },
                                input.curve
                            );
                            const decompressed = iso.decompressEccPublicKey(derived, input.curve);
                            return iso.encodeObject(
                                {
                                    generated,
                                    decompressed,
                                    publicKey: derived,
                                    compressed: iso.compressEccPublicKey(decompressed, input.curve),
                                },
                                'hex'
                            );
                        },
                        { privateKey: hex(privateKey), curve }
                    );

                    expect(inBrowser.publicKey).to.equal(hex(publicKey));
                    expect(inBrowser.compressed).to.equal(hex(publicKey));
                    expect(inBrowser.decompressed).to.equal(
                        hex(NodeIsoCrypto.decompressEccPublicKey(publicKey, curve))
                    );
                    // Node.js validates the key it is given
                    expect(
                        hex(NodeIsoCrypto.generateEccPublicKey(fromHex(inBrowser.generated), curve))
                    ).to.have.length(hex(publicKey).length);
                }
            });

            withPage.test(
                'ECDH encrypts and decrypts with Node.js, both ways',
                async ({ page }) => {
                    const data = 'Hello, would you like a cup of tea?';
                    for (const curve of curves) {
                        const nodePrivateKey = await NodeIsoCrypto.generateEccPrivateKey(curve);
                        const nodePublicKey = NodeIsoCrypto.generateEccPublicKey(
                            nodePrivateKey,
                            curve
                        );

                        const fromBrowser = await page.evaluate(
                            async input => {
                                const iso = globalThis.isoCrypto;
                                const { encrypted, iv, publicKey } = await iso.eccEncrypt(
                                    {
                                        data: input.data,
                                        privateKey: await iso.generateEccPrivateKey(input.curve),
                                        publicKey: { text: input.publicKey, encoding: 'hex' },
                                    },
                                    { curve: input.curve }
                                );
                                return iso.encodeObject({ encrypted, iv, publicKey }, 'hex');
                            },
                            { data, curve, publicKey: hex(nodePublicKey) }
                        );
                        const decrypted = await NodeIsoCrypto.eccDecrypt(
                            {
                                encrypted: fromHex(fromBrowser.encrypted),
                                iv: fromHex(fromBrowser.iv),
                                publicKey: fromHex(fromBrowser.publicKey),
                                privateKey: nodePrivateKey,
                            },
                            { curve }
                        );
                        expect(NodeIsoCrypto.encode(decrypted)).to.equal(data);

                        const browserPrivateKey = await page.evaluate(
                            async input =>
                                globalThis.isoCrypto.encode(
                                    await globalThis.isoCrypto.generateEccPrivateKey(input),
                                    'hex'
                                ),
                            curve
                        );
                        const fromNode = await NodeIsoCrypto.eccEncrypt(
                            {
                                data,
                                privateKey: nodePrivateKey,
                                publicKey: NodeIsoCrypto.generateEccPublicKey(
                                    fromHex(browserPrivateKey),
                                    curve
                                ),
                            },
                            { curve }
                        );
                        const decryptedInBrowser = await page.evaluate(
                            async input =>
                                globalThis.isoCrypto.encode(
                                    await globalThis.isoCrypto.eccDecrypt(
                                        {
                                            encrypted: { text: input.encrypted, encoding: 'hex' },
                                            iv: { text: input.iv, encoding: 'hex' },
                                            publicKey: { text: input.publicKey, encoding: 'hex' },
                                            privateKey: { text: input.privateKey, encoding: 'hex' },
                                        },
                                        { curve: input.curve }
                                    )
                                ),
                            {
                                encrypted: hex(fromNode.encrypted),
                                iv: hex(fromNode.iv),
                                publicKey: hex(fromNode.publicKey),
                                privateKey: browserPrivateKey,
                                curve,
                            }
                        );
                        expect(decryptedInBrowser).to.equal(data);
                    }
                    expect(await webCryptoCalls(page)).to.include('crypto.subtle.deriveKey');
                }
            );

            withPage.test(
                'ECDH takes a private key of any length, as Node.js does',
                async ({ page }) => {
                    const data = 'Short and sweet';
                    for (const curve of curves) {
                        const nodePrivateKey = await NodeIsoCrypto.generateEccPrivateKey(curve);
                        const nodePublicKey = hex(
                            NodeIsoCrypto.generateEccPublicKey(nodePrivateKey, curve)
                        );
                        // Without its leading zero bytes, and with one too many
                        for (const privateKey of ['07', `00${'07'.padStart(132, '0')}`]) {
                            const fromBrowser = await page.evaluate(
                                async input => {
                                    const iso = globalThis.isoCrypto;
                                    const { encrypted, iv, publicKey } = await iso.eccEncrypt(
                                        {
                                            data: input.data,
                                            privateKey: { text: input.privateKey, encoding: 'hex' },
                                            publicKey: { text: input.publicKey, encoding: 'hex' },
                                        },
                                        { curve: input.curve }
                                    );
                                    return iso.encodeObject({ encrypted, iv, publicKey }, 'hex');
                                },
                                { data, curve, privateKey, publicKey: nodePublicKey }
                            );
                            const decrypted = await NodeIsoCrypto.eccDecrypt(
                                {
                                    encrypted: fromHex(fromBrowser.encrypted),
                                    iv: fromHex(fromBrowser.iv),
                                    publicKey: fromHex(fromBrowser.publicKey),
                                    privateKey: nodePrivateKey,
                                },
                                { curve }
                            );
                            expect(NodeIsoCrypto.encode(decrypted)).to.equal(data);
                        }
                    }
                }
            );

            withPage.test(
                'ECDH refuses an uncompressed public key off the curve, as Node.js does',
                async ({ page }) => {
                    for (const curve of curves) {
                        const x = NodeIsoCrypto.generateEccPublicKey(
                            new Uint8Array([8]),
                            curve
                        ).subarray(1);
                        // No point (x, 0) is on these curves: their order is odd, so no point is its own negation
                        const offCurve = hex(
                            new Uint8Array([4, ...x, ...new Uint8Array(x.length)])
                        );
                        const input = { curve, publicKey: offCurve };
                        await expect(
                            NodeIsoCrypto.eccEncrypt(
                                {
                                    data: 'data',
                                    privateKey: new Uint8Array([7]),
                                    publicKey: { text: offCurve, encoding: 'hex' },
                                },
                                { curve }
                            )
                        ).to.be.rejectedWith(Error);
                        await expect(
                            page.evaluate(
                                async ({ curve: inputCurve, publicKey: inputKey }) =>
                                    globalThis.isoCrypto.eccEncrypt(
                                        {
                                            data: 'data',
                                            privateKey: new Uint8Array([7]),
                                            publicKey: { text: inputKey, encoding: 'hex' },
                                        },
                                        { curve: inputCurve }
                                    ),
                                input
                            )
                        ).to.be.rejectedWith(/Public key is not a point on the curve/v);
                    }
                }
            );

            withPage.test('Seals and opens with Node.js, both ways', async ({ page }) => {
                const data = 'Hello, would you like a cup of tea?';
                const info = 'chat v1';
                const privateKey = await NodeIsoCrypto.generateEccPrivateKey();
                const publicKey = NodeIsoCrypto.generateEccPublicKey(privateKey);

                const sealedInBrowser = await page.evaluate(
                    async input => {
                        const iso = globalThis.isoCrypto;
                        const sealed = await iso.seal(
                            {
                                data: input.data,
                                publicKey: { text: input.publicKey, encoding: 'hex' },
                            },
                            { info: input.info }
                        );
                        return iso.encode(sealed, 'hex');
                    },
                    { data, info, publicKey: hex(publicKey) }
                );
                const opened = await NodeIsoCrypto.open(
                    { privateKey, sealed: fromHex(sealedInBrowser) },
                    { info }
                );
                expect(NodeIsoCrypto.encode(opened)).to.equal(data);

                const sealedOnNode = await NodeIsoCrypto.seal({ data, publicKey }, { info });
                const openedInBrowser = await page.evaluate(
                    async input => {
                        const iso = globalThis.isoCrypto;
                        const bytes = await iso.open(
                            {
                                sealed: { text: input.sealed, encoding: 'hex' },
                                privateKey: { text: input.privateKey, encoding: 'hex' },
                            },
                            { info: input.info }
                        );
                        return iso.encode(bytes);
                    },
                    { info, privateKey: hex(privateKey), sealed: hex(sealedOnNode) }
                );
                expect(openedInBrowser).to.equal(data);
                expect(await webCryptoCalls(page)).to.include.members([
                    'crypto.subtle.deriveKey',
                    'crypto.subtle.encrypt',
                    'crypto.subtle.decrypt',
                ]);
            });

            withPage.test(
                'Refuses a sealed message that was changed, as Node.js does',
                async ({ page }) => {
                    for (const run of sealedFailures) {
                        const { name, message, classes } = await inPage(page, run);
                        const nodeFailure = await describeFailure(nodeIsoCrypto, run);
                        expect({ name, message, classes }).to.deep.equal({
                            name: 'IsoCryptoDecryptionError',
                            message: nodeFailure.message,
                            classes: nodeFailure.classes,
                        });
                    }
                }
            );

            withPage.test('Signs and verifies with Node.js, both ways', async ({ page }) => {
                const data = 'This is my text';
                const privateKey = await NodeIsoCrypto.generateEd25519PrivateKey();
                const publicKey = await NodeIsoCrypto.generateEd25519PublicKey(privateKey);
                const signature = await NodeIsoCrypto.signEd25519({ data, privateKey });

                const inBrowser = await page.evaluate(
                    async input => {
                        const iso = globalThis.isoCrypto;
                        const key = { text: input.privateKey, encoding: 'hex' } as const;
                        const signed = {
                            data: input.data,
                            publicKey: { text: input.publicKey, encoding: 'hex' },
                            signature: { text: input.signature, encoding: 'hex' },
                        } as const;
                        const generated = await iso.generateEd25519PrivateKey();
                        return {
                            ...iso.encodeObject(
                                {
                                    publicKey: await iso.generateEd25519PublicKey(key),
                                    signature: await iso.signEd25519({
                                        data: input.data,
                                        privateKey: key,
                                    }),
                                },
                                'hex'
                            ),
                            generatedBytes: generated.length,
                            isValid: await iso.verifyEd25519(signed),
                            isOtherDataValid: await iso.verifyEd25519({ ...signed, data: 'Other' }),
                        };
                    },
                    {
                        data,
                        privateKey: hex(privateKey),
                        publicKey: hex(publicKey),
                        signature: hex(signature),
                    }
                );

                expect(inBrowser).to.deep.include({
                    publicKey: hex(publicKey),
                    generatedBytes: 32,
                    isValid: true,
                    isOtherDataValid: false,
                });
                // Verified, rather than compared with Node.js's, as an engine may sign the same data differently each time
                expect(
                    await NodeIsoCrypto.verifyEd25519({
                        data,
                        publicKey,
                        signature: fromHex(inBrowser.signature),
                    })
                ).to.equal(true);
                expect(await webCryptoCalls(page)).to.include.members([
                    'crypto.subtle.sign',
                    'crypto.subtle.verify',
                ]);
            });

            withPage.test(
                'Accepts only the Ed25519 signature every platform does',
                async ({ page }) => {
                    const verifyAll = async (
                        iso: typeof NodeIsoCrypto,
                        cases: typeof speccheck
                    ) => {
                        const answers = await Promise.all(
                            cases.map(async ({ data, publicKey, signature }) =>
                                iso.verifyEd25519({
                                    data: { text: data, encoding: 'hex' },
                                    publicKey: { text: publicKey, encoding: 'hex' },
                                    signature: { text: signature, encoding: 'hex' },
                                })
                            )
                        );
                        return answers.map(isValid => (isValid ? 'T' : 'f')).join('');
                    };
                    const inBrowser = await page.evaluate<string>(
                        `(${verifyAll.toString()})(globalThis.isoCrypto, ${JSON.stringify(speccheck)})`
                    );
                    expect(inBrowser).to.equal('fffTffffffff');
                    expect(await verifyAll(NodeIsoCrypto, speccheck)).to.equal(inBrowser);
                }
            );

            withPage.test(
                'Refuses every Ed25519 signature for a key that is no point on the curve',
                async ({ page }) => {
                    const isValid = await page.evaluate(async () => {
                        const iso = globalThis.isoCrypto;
                        const privateKey = await iso.generateEd25519PrivateKey();
                        const publicKey = new Uint8Array(32);
                        // No point has y = 2
                        publicKey[0] = 2;
                        return iso.verifyEd25519({
                            publicKey,
                            data: 'data',
                            signature: await iso.signEd25519({ data: 'data', privateKey }),
                        });
                    });
                    expect(isValid).to.equal(false);
                    // The platform answered, as iso-crypto doesn't look for the point
                    expect(await webCryptoCalls(page)).to.include('crypto.subtle.verify');
                }
            );

            withPage.test(
                'A signature that is not valid text does not match, and throws as in iso-crypto 3 with unsafe-legacy-errors',
                async ({ page }) => {
                    const results = await page.evaluate(async () => {
                        const { isoCrypto: iso } = globalThis;
                        const publicKey = await iso.generateEd25519PublicKey(new Uint8Array(32));
                        const attempt = async (call: () => Promise<unknown>) => {
                            try {
                                return await call();
                            } catch (error) {
                                return (error as Error).name;
                            }
                        };
                        const all: unknown[] = [];
                        for (const signature of [
                            { text: 'zz', encoding: 'hex' },
                            { text: 'abc', encoding: 'hex' },
                            { text: '!', encoding: 'base64' },
                            { text: 'q8E==', encoding: 'base64' },
                        ] as const) {
                            const params = { signature, data: 'data', secret: 'secret' };
                            all.push([
                                await iso.verifyHmac(params),
                                await iso.verifyEd25519({ data: 'data', publicKey, signature }),
                                await attempt(async () =>
                                    iso.unsafeLegacyErrors.verifyHmac(params)
                                ),
                            ]);
                        }
                        return all;
                    });
                    expect(results).to.deep.equal([
                        [false, false, 'TypeError'],
                        [false, false, false],
                        [false, false, 'InvalidCharacterError'],
                        [false, false, false],
                    ]);
                }
            );

            withPage.test('Derives keys with Web Crypto, matching Node.js', async ({ page }) => {
                for (const options of [
                    { iterations: 1000 },
                    { algorithm: 'HKDF', info: 'context' },
                ] as const) {
                    const params = { secret: 'password', salt: 'salt' };
                    const derived = await page.evaluate(
                        async input =>
                            globalThis.isoCrypto.encode(
                                await globalThis.isoCrypto.deriveKey(input.params, input.options),
                                'hex'
                            ),
                        { params, options }
                    );

                    expect(derived).to.equal(hex(await NodeIsoCrypto.deriveKey(params, options)));
                }
                expect(await webCryptoCalls(page)).to.include('crypto.subtle.deriveBits');
            });
        });
    }
});
