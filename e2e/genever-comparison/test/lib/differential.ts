import type { ChildProcess } from 'node:child_process';
import type { GenerateCase, Json } from '#test/lib/schema-arbitrary.js';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import Path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
    genever,
    GeneverInvalidSchemaError,
    GeneverLoadError,
    GeneverStrictModeError,
    GeneverUnsupportedError,
} from 'genever';

/**
 * How an implementation answered a case: `ok`, the kind of its error (`invalid`, `strict`, `unsupported` or `load`), or
 * `crash` (the TypeScript genever throwing anything else) or `panic` (genever-go panicking), which are always bugs.
 */
export interface GenerateResult {
    readonly kind: string;
    readonly pointer?: string;
    readonly message?: string;
}

const errorKinds = [
    ['invalid', GeneverInvalidSchemaError],
    ['strict', GeneverStrictModeError],
    ['unsupported', GeneverUnsupportedError],
    ['load', GeneverLoadError],
] as const;

/**
 * Options the TypeScript genever runs with beside genever-go. With `openObjects`, its type of a schema accepts every
 * value the schema does, from a literal or a variable, which is what the value checks assert: without, a type of only
 * optional properties rejects a variable holding none of them (TypeScript's weak type check).
 */
export const tsOptions = { openObjects: true, strict: false } as const;

/**
 * Runs the TypeScript genever on a case.
 *
 * @param item - schema and options
 * @returns how it answered
 */
export const tsGenerate = ({ schema, openApi30, strict }: GenerateCase): GenerateResult => {
    try {
        genever(schema, { ...tsOptions, openApi30, strict });
        return { kind: 'ok' };
    } catch (error) {
        for (const [kind, errorClass] of errorKinds) {
            if (error instanceof errorClass) {
                return { kind, pointer: error.pointer, message: error.message };
            }
        }
        return { kind: 'crash', message: String(error) };
    }
};

/**
 * Genever-go's helper for this test, built by it rather than an Nx target, as the interop e2e of idempotency-keys
 * builds its Go server: no lifecycle stage builds Go binaries, and the test target hashes the Go sources. Go's build
 * cache keeps a rebuild to about a second.
 */
const goProject = fileURLToPath(new URL('../../../genever-go-comparison', import.meta.url));
const goBinary = Path.join(
    fileURLToPath(new URL('../..', import.meta.url)),
    'bin',
    'genever-differential'
);

/**
 * Builds genever-go's helper.
 */
export const buildGoHelper = async (): Promise<void> => {
    await promisify(execFile)('go', ['build', '-o', goBinary, './cmd/differential'], {
        cwd: goProject,
    });
};

/**
 * How long genever-go may take on one case before it is taken to hang: far longer than any case takes, so it only
 * decides how soon a hang is reported, never whether a case passes.
 */
const hangMs = 30_000;

/**
 * Genever-go running as a child process, answering one case at a time. A case it hangs on, or dies on (as on a stack
 * overflow, which Go can't recover from), is answered `hang` or `died`, and a new process takes the next.
 */
export class GoGenerator {
    #child: ChildProcess | null = null;
    #pending: ((result: GenerateResult) => void) | null = null;
    #stderr = '';

    /**
     * Runs genever-go on a case.
     *
     * @param item - schema and options
     * @returns how it answered
     */
    public async generate(item: GenerateCase): Promise<GenerateResult> {
        this.#child ??= this.#start();
        const child = this.#child;
        return new Promise(resolve => {
            const timer = setTimeout(() => {
                this.#child = null;
                child.kill('SIGKILL');
                this.#settle({ kind: 'hang' });
            }, hangMs);
            this.#pending = result => {
                clearTimeout(timer);
                resolve(result);
            };
            child.stdin!.write(`${JSON.stringify(item)}\n`);
        });
    }

    public close(): void {
        this.#child?.stdin!.end();
        this.#child = null;
    }

    #start(): ChildProcess {
        const child = spawn(goBinary, ['generate'], { stdio: ['pipe', 'pipe', 'pipe'] });
        this.#stderr = '';
        child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
            this.#stderr += chunk;
        });
        createInterface({ input: child.stdout }).on('line', line => {
            this.#settle(JSON.parse(line) as GenerateResult);
        });
        child.on('exit', () => {
            if (this.#child !== child) {
                return;
            }

            this.#child = null;
            this.#settle({ kind: 'died', message: this.#stderr.slice(0, 2000) });
        });
        return child;
    }

    #settle(result: GenerateResult): void {
        const pending = this.#pending;
        this.#pending = null;
        pending?.(result);
    }
}

/**
 * How two implementations' answers to a case differ: both succeed, or both fail with the same kind of error at the same
 * pointer. A crash or panic is never the same.
 *
 * @param ts - the TypeScript genever's answer
 * @param go - genever-go's
 * @returns what differs, or `null` when they agree
 */
export const generateDifference = (ts: GenerateResult, go: GenerateResult): string | null => {
    if (ts.kind === 'crash' || ['died', 'hang', 'panic'].includes(go.kind)) {
        return `ts ${ts.kind} ${ts.message ?? ''}; go ${go.kind} ${go.message ?? ''}`;
    }
    if (ts.kind !== go.kind || ts.pointer !== go.pointer) {
        return `ts ${ts.kind} at ${ts.pointer ?? '-'} (${ts.message ?? ''}); go ${go.kind} at ${go.pointer ?? '-'} (${go.message ?? ''})`;
    }
    return null;
};

/**
 * A schema genever-go generates from, and the JSON values to decode into its type.
 */
export interface DecodeCase {
    readonly schema: Json;
    readonly values: readonly Json[];
}

/**
 * What happened to a case in genever-go: `error` when generating failed, `build` when its source didn't build, and
 * otherwise `outcomes`, one per value: `held` (decoded, and encoded back unchanged), `changed`, `rejected` or `panicked`.
 */
export interface DecodeResult {
    readonly error?: string;
    readonly build?: readonly string[];
    readonly outcomes?: readonly string[];
}

/**
 * Generates each case's Go types, and decodes its values into them, all in one Go build.
 *
 * @param cases - schemas and values
 * @returns what happened to each
 */
export const goDecode = async (cases: readonly DecodeCase[]): Promise<DecodeResult[]> => {
    const dir = await mkdtemp(Path.join(tmpdir(), 'genever-differential-'));
    try {
        const file = Path.join(dir, 'cases.json');
        await writeFile(file, JSON.stringify(cases));
        const { stdout } = await promisify(execFile)(goBinary, ['decode', file], {
            maxBuffer: 2 ** 30,
        });
        return JSON.parse(stdout) as DecodeResult[];
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
};

/**
 * Reads a JSON file of pinned cases.
 *
 * @param url - file
 * @returns its cases
 */
export const readCases = async <T>(url: URL): Promise<T> =>
    JSON.parse(await readFile(url, 'utf8')) as T;
