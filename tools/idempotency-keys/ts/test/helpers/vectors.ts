import { readFile, realpath } from 'node:fs/promises';
import Path from 'node:path';
import testVectors from '@leyman/idempotency-keys-test-vectors/test-vectors.json' with {
    type: 'json',
};

export interface VectorResponse {
    readonly status: number;
    readonly headers: readonly (readonly [string, string])[];
    readonly body: string;
}

export interface VectorRequest {
    readonly scope: string;
    readonly operation?: string;
    readonly key: string;
    readonly method: string;
    readonly target: string;
    readonly headers: readonly (readonly [string, string])[];
    readonly body: string;
}

export type Expectation = 'conflict' | 'mismatch' | 'replay' | 'run';

export type Step =
    | { readonly advance: number }
    | { readonly await: string; readonly expect: Expectation; readonly response?: VectorResponse }
    | {
          readonly begin: string;
          readonly request: string;
          readonly expect: Expectation;
          readonly response?: VectorResponse;
      }
    | { readonly release: string; readonly expect: boolean }
    | { readonly renew: string; readonly expect: boolean }
    | {
          readonly respond: string;
          readonly response: VectorResponse;
          readonly expect: 'error' | 'lost' | 'released' | 'stored';
      }
    | { readonly sleep: number }
    | { readonly start: string; readonly request: string };

export interface Scenario {
    readonly description: string;
    readonly options?: {
        readonly ttlMs?: number;
        readonly leaseMs?: number;
        readonly waitMs?: number;
    };
    readonly requests: Readonly<Record<string, VectorRequest>>;
    readonly steps: readonly Step[];
}

export interface Vectors {
    readonly specVersion: string;
    readonly defaults: {
        readonly ttlMs: number;
        readonly leaseMs: number;
        readonly waitMs: number;
    };
    readonly keys: readonly {
        readonly description: string;
        readonly header: readonly string[];
        readonly key?: string | null;
        readonly error?: true;
    }[];
    readonly targets: readonly { readonly raw: string; readonly target: string }[];
    readonly identities: readonly {
        readonly description: string;
        readonly scope: string;
        readonly operation?: string;
        readonly key: string;
        readonly identity: string;
    }[];
    readonly fingerprints: readonly {
        readonly description: string;
        readonly method: string;
        readonly target: string;
        readonly headers: readonly (readonly [string, string])[];
        readonly named: readonly string[];
        readonly body: string;
        readonly fingerprint: string;
    }[];
    readonly valkeyScripts: {
        readonly claim: string;
        readonly complete: string;
        readonly release: string;
        readonly renew: string;
    };
    readonly scenarios: readonly Scenario[];
}

/**
 * The shared test vectors, typed by their README.
 */
export const vectors = testVectors as unknown as Vectors;

/**
 * Reads the spec, `SPEC.md` beside this package. It is found from where the package's `node_modules` really is,
 * rather than relative to this file, as a copy of the package with only `node_modules` linked, such as StrykerJS's
 * sandbox, has no parent directory of its own.
 *
 * @returns The spec's Markdown
 */
export const readSpec = async (): Promise<string> => {
    const nodeModules = await realpath(new URL('../../node_modules', import.meta.url));
    return readFile(Path.join(nodeModules, '..', '..', 'SPEC.md'), 'utf8');
};
