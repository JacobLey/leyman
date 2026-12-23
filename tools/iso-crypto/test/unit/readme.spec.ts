import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { transform } from '@swc/core';
import { expect } from '@leyman/expect';
import { before, suite, test } from 'mocha-chain';

/**
 * Values for what an example takes as given (its hidden `declare` lines), by the heading it is under.
 */
const given: Readonly<Record<string, string>> = {
    // The example of the Standard Webhooks specification, after a signature of another secret and one that isn't base64
    HMAC: `
        const headers = {
            'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek',
            'webhook-signature': 'v1a,abc v1,*** v1,AAAA v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
            'webhook-timestamp': '1614265330',
        };
        const body = '{"test": 2432232314}';`,
    Errors: `
        import { encrypt } from 'iso-crypto';
        const secret = 'secret';
        const { encrypted, iv } = await encrypt({ data: 'data', secret: 'another' });`,
    'Text and bytes have to be valid UTF-8': `
        import { encrypt } from 'iso-crypto';
        const password = 'correct \\u{D800} horse';
        const { encrypted, iv } = await encrypt({
            data: 'data',
            secret: { text: password, encoding: 'unsafe-lossy-utf8' },
        });`,
    'CBC and CTR need a key that fits': `
        import { encrypt } from 'iso-crypto';
        const secret = new Uint8Array([7]);
        const { encrypted, iv } = await encrypt(
            { data: 'data', secret },
            {
                encryption: { cipher: 'AES', size: 256, mode: 'CTR' },
                hash: 'raw',
                unsafeFitKey: true,
            }
        );`,
    'An empty secret is refused': `
        import { encrypt } from 'iso-crypto';
        const { encrypted, iv } = await encrypt(
            { data: 'data', secret: '' },
            { unsafeEmptySecret: true }
        );`,
    '`deriveKey` with PBKDF2 needs `iterations`': `
        const password = 'correct horse battery staple';
        const salt = new Uint8Array(16);`,
    'Additional authenticated data': `
        const data = 'data';
        const secret = 'secret';
        const userId = 1;`,
};

/**
 * What an example leaves in its variables, by name, where no comment beside them says so.
 */
const results: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    HMAC: { isValid: true },
    Signatures: { isValid: true },
    Errors: { decrypted: null },
};

interface Example {
    readonly title: string;
    readonly heading: string;
    readonly code: string;
}

const examplePattern =
    /(?:^ *<!-- twoslash\n(?<hidden>[\s\S]*?)-->\n)?^(?<indent> *)```ts\n(?<shown>[\s\S]*?)^ *```$/gmv;

const readExamples = (readme: string): Example[] => {
    const examples: Example[] = [];
    for (const section of readme.split(/^#+ /mv).slice(1)) {
        const heading = section.slice(0, section.indexOf('\n'));
        for (const { groups } of section.matchAll(examplePattern)) {
            const {
                hidden = '',
                indent,
                shown,
            } = groups as {
                hidden?: string;
                indent: string;
                shown: string;
            };
            const imports = hidden
                .split('\n')
                .filter(line => line.trimStart().startsWith('import '));
            examples.push({
                heading,
                title: `${heading} (${examples.length + 1})`,
                code: [
                    ...imports,
                    ...(hidden.includes('declare ') ? [given[heading]] : []),
                    ...shown.split('\n').map(line => line.slice(indent.length)),
                ].join('\n'),
            });
        }
    }
    return examples;
};

// `encode(hashed, 'hex'); // 0440…`, and `const decrypted = …; // 'This is my message'`
const outputPattern = /^(?<expression>encode\(.*\)); \/\/ (?<output>\S+)$/gmv;
const variablePattern = /^const (?<name>\w+) = (?:(?!^const )[\s\S])*?; \/\/ '(?<value>.*)'$/gmv;

/**
 * What an example's variables hold, by the comments beside them and `results`.
 *
 * @param example - what the README shows, with its given values
 * @returns value of each variable that either names
 */
const statedVariables = ({ heading, code }: Example): Record<string, unknown> => ({
    ...Object.fromEntries(
        code.matchAll(variablePattern).map(({ groups }) => [groups!.name!, groups!.value!] as const)
    ),
    ...Object.fromEntries(
        Object.entries(results[heading] ?? {}).filter(([name]) => code.includes(`\nconst ${name}`))
    ),
});

/**
 * Runs an example as a module.
 *
 * @param directory - where to write it: inside the package, so `iso-crypto` resolves to it by its own name
 * @param example - what the README shows, with its given values
 * @returns its variables, and each output it has beside the one it states
 */
const runExample = async (
    directory: string,
    { title, code }: Example
): Promise<{ variables: Record<string, unknown>; outputs: [actual: string, stated: string][] }> => {
    const names = code
        .matchAll(/^const (?<name>\w+)/gmv)
        .map(({ groups }) => groups!.name)
        .toArray();
    const source = [
        'export const outputs = [];',
        code.replaceAll(outputPattern, "outputs.push([$<expression>, '$<output>']);"),
        `export const variables = { ${names.join(', ')} };`,
    ].join('\n');
    const compiled = await transform(source, {
        configFile: false,
        swcrc: false,
        jsc: { parser: { syntax: 'typescript' }, target: 'esnext' },
    });
    const file = path.join(directory, `${title.replaceAll(/\W+/gv, '-')}.js`);
    await writeFile(file, compiled.code);
    return (await import(pathToFileURL(file).href)) as Awaited<ReturnType<typeof runExample>>;
};

const read = async (file: string): Promise<string> =>
    readFile(path.join(import.meta.dirname, '../..', file), 'utf8');
const readme = [await read('README.md'), await read('UPGRADING.md')].join('\n');
const examples = readExamples(readme);

suite('Examples of the README and the upgrade notes', () => {
    const withDirectory = before(async () => ({
        directory: await mkdtemp(path.join(import.meta.dirname, '../readme-')),
    }));

    withDirectory.after(async ({ directory }) => {
        await rm(directory, { recursive: true });
    });

    for (const example of examples) {
        withDirectory.test(`${example.title} does what it says`, async ({ directory }) => {
            const { variables, outputs } = await runExample(directory, example);
            expect(outputs.map(([actual]) => actual)).to.deep.equal(
                outputs.map(([, stated]) => stated)
            );
            expect(variables).to.deep.include(statedVariables(example));
        });
    }

    test('Checks what each kind of example says', () => {
        const count = (heading: string): number =>
            examples
                .filter(example => example.heading === heading)
                .reduce((sum, example) => sum + Object.keys(statedVariables(example)).length, 0);
        expect(count('Symmetric Encryption')).to.equal(2);
        expect(count('ECC')).to.equal(2);
        expect(count('Sealed Messages')).to.equal(1);
        expect(count('Signatures')).to.equal(1);
        expect(count('HMAC')).to.equal(1);
        expect(readme.match(outputPattern)).to.have.length(3);
    });
});
