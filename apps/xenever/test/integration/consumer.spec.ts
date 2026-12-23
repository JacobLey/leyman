import type { Context } from 'mocha';
import { execFile } from 'node:child_process';
import { cp, mkdir, writeFile } from 'node:fs/promises';
import Path from 'node:path';
import { dir } from 'tmp-promise';
import { expect } from '@leyman/expect';
import { before, suite } from 'mocha-chain';
import { generate, loadXsd } from 'xenever/xsd';
import { codegenFixtures } from '#test/unit/codegen/fixtures.js';

/**
 * Runs a compiler over a project.
 *
 * @param compiler - name of its binary
 * @param project - path to the project
 * @returns its exit code and the problems it prints
 */
const compile = async (
    compiler: string,
    project: string
): Promise<{ readonly code: number; readonly problems: string }> =>
    new Promise(resolve => {
        const child = execFile(
            Path.resolve('node_modules/.bin', compiler),
            ['-p', project, '--outDir', Path.join(project, compiler)],
            {
                maxBuffer: Number.POSITIVE_INFINITY,
                // Turns off the coverage a child process inherits, which makes the compiler take three times as long
                // https://nodejs.org/api/cli.html#node_v8_coveragedir
                // eslint-disable-next-line n/no-process-env -- The rest of the environment stays as it is
                env: { ...process.env, NODE_V8_COVERAGE: '' },
            },
            (error, stdout, stderr) => {
                resolve({ code: child.exitCode ?? (error ? -1 : 0), problems: stdout + stderr });
            }
        );
    });

/**
 * A `tsconfig.json` as strict as TypeScript goes, that also writes declarations, as a package or a composite
 * project does: TypeScript then writes out the type of every exported const, for which it needs a name for each
 * type of xenever's in it.
 */
const tsconfig = {
    compilerOptions: {
        target: 'esnext',
        module: 'nodenext',
        lib: ['esnext', 'dom'],
        types: [],
        strict: true,
        exactOptionalPropertyTypes: true,
        noUncheckedIndexedAccess: true,
        declaration: true,
        outDir: 'dist',
        rootDir: 'src',
    },
    include: ['src'],
};

/**
 * Every kind of schema value a module may export.
 */
const everyBuilder = `import { x } from 'xenever';

export const facets = x.token({ maxLength: 4 });
export const big = x.long({ bigint: true, minInclusive: 0 });
export const list = x.list(x.int(), { maxLength: 2 });
export const union = x.union([x.int(), x.token()], { enumeration: ['1', 'a'] });
export const named = x.named('Code', facets);
export const attribute = x.attribute('id', x.token(), { use: 'required' });
export const anyAttribute = x.anyAttribute({ processContents: 'lax' });
export const any = x.any({ processContents: 'lax', declarations: () => [note] });
export const note = x.element('note', x.string());
export const sequence = x.sequence([note, x.element('count', x.integer())]);
export const choice = x.choice([note, sequence], { maxOccurs: 'unbounded' });
export const all = x.all([note]);
export const lazy = x.lazy(() => note, { minOccurs: 0 });
export const type = x.complex({ attributes: [attribute], content: sequence });
export const key = x.key('k', 'item', ['@id']);
interface Group { attributes: x.NoProperties; children: { item?: Item[] } }
type Item = ({ attributes: x.NoProperties } & { type: 'Item' }) | (Group & { type: 'Group' });
export const item = x.complex({ name: 'Item' });
export const group = x.complex({
    name: 'Group',
    content: x.sequence([
        x.element('item', item, {
            types: (): [x.ComplexOf<'Group', Group>] => [group],
            minOccurs: 0,
            maxOccurs: 'unbounded',
        }),
    ]),
});
export const element = x.element('order', type, {
    identity: [key, x.unique('u', 'item', ['@id']), x.keyref('r', key, 'line', ['@id'])],
});
`;

/**
 * A module with a schema of many children, written by hand, that reads one of them.
 *
 * @param group - how the children are grouped
 * @param count - how many
 * @returns its source
 */
const wideModule = (group: 'all' | 'sequence', count: number): string => {
    const particles = Array.from(
        { length: count },
        (_, i) => `x.element('c${i}', x.int(), { minOccurs: ${i % 2} })`
    );
    return `import { parse, x } from 'xenever';

export const wide = x.element('wide', x.complex({ content: x.${group}([${particles.join(', ')}]) }));
const { children } = parse('<wide/>', wide);
export const optional: number | undefined = children.c0;
export const required: number = children.c1;
// @ts-expect-error -- optional
export const wrong: number = children.c0;
`;
};

/**
 * An XSD with a type of many children.
 *
 * @param group - how the children are grouped
 * @param count - how many
 * @returns its text
 */
const wideXsd = (group: 'all' | 'sequence', count: number): string => {
    const children = Array.from(
        { length: count },
        (_, i) => `<xs:element name="c${i}" type="xs:int" minOccurs="${i % 2}"/>`
    );
    return `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
        <xs:element name="wide" type="Wide"/>
        <xs:complexType name="Wide"><xs:${group}>${children.join('')}</xs:${group}></xs:complexType>
    </xs:schema>`;
};

/**
 * An XSD of the shape of a markup language: each element holds any number of any of them.
 *
 * @param count - how many elements
 * @returns its text
 */
const markupXsd = (count: number): string => {
    const names = Array.from({ length: count }, (_, i) => `e${i}`);
    const elements = names.map(
        name => `<xs:element name="${name}"><xs:complexType mixed="true">
            <xs:group ref="inline" minOccurs="0" maxOccurs="unbounded"/>
        </xs:complexType></xs:element>`
    );
    return `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
        <xs:group name="inline"><xs:choice>
            ${names.map(name => `<xs:element ref="${name}"/>`).join('')}
        </xs:choice></xs:group>
        ${elements.join('')}
    </xs:schema>`;
};

/**
 * An XSD of types that each hold an element of the next.
 *
 * @param count - how many types
 * @returns its text
 */
const chainXsd = (count: number): string => {
    const types = Array.from(
        { length: count },
        (_, i) => `<xs:complexType name="T${i}"><xs:sequence>
            <xs:element name="next" type="${i + 1 < count ? `T${i + 1}` : 'xs:int'}"/>
        </xs:sequence></xs:complexType>`
    );
    return `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
        <xs:element name="chain" type="T0"/>${types.join('')}
    </xs:schema>`;
};

/**
 * An XSD of a type of choices in a sequence, each between two elements.
 *
 * @param count - how many choices
 * @returns its text
 */
const choicesXsd = (count: number): string => {
    const choices = Array.from(
        { length: count },
        (_, i) => `<xs:choice>
            <xs:element name="a${i}" type="xs:int"/><xs:element name="b${i}" type="xs:string"/>
        </xs:choice>`
    );
    return `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema">
        <xs:element name="choices" type="Choices"/>
        <xs:complexType name="Choices"><xs:sequence>${choices.join('')}</xs:sequence></xs:complexType>
    </xs:schema>`;
};

/**
 * Turns a generated module into one that checks its types: the consts of complex types lose their annotations, so
 * `x.Infer` works their values out from the builders, and each must be exactly the type printed.
 *
 * @param text - the generated TypeScript
 * @returns the module, which doesn't compile when a type differs
 */
const comparedTypes = (text: string): string => {
    // The names of both a const and a type: an element's type has a const of another name.
    const consts = new Set(
        text
            .matchAll(/^export const (?<name>[\p{ID_Continue}$]+)/gmv)
            .map(match => match.groups!.name!)
    );
    const names = text
        .matchAll(/^export (?:interface|type) (?<name>[\p{ID_Continue}$]+)/gmv)
        .map(match => match.groups!.name!)
        .filter(name => consts.has(name))
        .toArray();
    const unannotated = text.replaceAll(
        /^(?<start>export const [\p{ID_Continue}$]+): x\.ComplexOf<.*?> = x\.complex\(/gmv,
        '$<start> = x.complex('
    );
    const checks = names.map(
        name => `export const same${name}: Same<x.Infer<typeof ${name}>, ${name}> = true;`
    );
    return `${unannotated}
type Same<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
${checks.join('\n')}
`;
};

suite('A project that installs xenever', () => {
    const withProject = before(async () => {
        const directory = await dir({ prefix: 'xenever-', unsafeCleanup: true });
        const project = directory.path;
        // What `files` publishes, apart from the CLI's launcher.
        const installed = Path.join(project, 'node_modules/xenever');
        await Promise.all([
            cp('dist', Path.join(installed, 'dist'), { recursive: true }),
            cp('package.json', Path.join(installed, 'package.json')),
            mkdir(Path.join(project, 'src'), { recursive: true }),
        ]);

        const wide = (['all', 'sequence'] as const).flatMap(group =>
            [22, 23, 100, 500].map(count => ({ group, count }))
        );
        const fixtures = await Promise.all(
            codegenFixtures.map(async ({ name, xsd, options }) => {
                const { text } = generate(await loadXsd(xsd, options));
                return [
                    [name, text],
                    [`compared-${name}`, comparedTypes(text)],
                ] as const;
            })
        );
        const shapes = await Promise.all(
            Object.entries({
                markup: markupXsd(100),
                chain: chainXsd(800),
                choices: choicesXsd(20),
            }).map(async ([name, xsd]) => {
                const set = await loadXsd('main.xsd', { readFile: async () => xsd });
                return [name, generate(set).text] as const;
            })
        );
        const sources: readonly (readonly [name: string, text: string])[] = [
            ['every-builder', everyBuilder],
            ...wide.map(
                ({ group, count }) => [`${group}-${count}`, wideModule(group, count)] as const
            ),
            ...(await Promise.all(
                wide.map(async ({ group, count }) => {
                    const set = await loadXsd('main.xsd', {
                        readFile: async () => wideXsd(group, count),
                    });
                    return [`generated-${group}-${count}`, generate(set).text] as const;
                })
            )),
            ...fixtures.flat(),
            ...shapes,
        ];
        await Promise.all([
            writeFile(Path.join(project, 'package.json'), '{ "type": "module" }'),
            writeFile(Path.join(project, 'tsconfig.json'), JSON.stringify(tsconfig)),
            ...sources.map(async ([name, text]) =>
                writeFile(Path.join(project, 'src', `${name}.ts`), text)
            ),
        ]);
        return { directory };
    });

    withProject.after(async ({ directory }) => {
        await directory.cleanup();
    });

    // Both versions of TypeScript xenever supports.
    for (const compiler of ['tsc6', 'tsc']) {
        withProject.test(
            `Compiles its schemas, and writes their types, with ${compiler}`,
            async function (this: Context, { directory }) {
                // A whole TypeScript project, of which some models have hundreds of children.
                this.timeout(60_000);
                expect(await compile(compiler, directory.path)).to.deep.equal({
                    code: 0,
                    problems: '',
                });
            }
        );
    }
});
