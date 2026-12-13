import FS from 'node:fs/promises';
import OS from 'node:os';
import Path from 'node:path';
import { ESLint } from 'eslint';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';

const readme = Path.resolve(import.meta.dirname, '../../README.md');

/**
 * Lints a file with the README's lint fence, the first `js` block of its "Unchecked rows and raw queries" section.
 *
 * @param filePath - where the file is, under the project
 * @param code - its text
 * @returns the rules that fired
 */
const lintWithFence = async (
    filePath: string,
    code: string
): Promise<readonly (string | null)[]> => {
    const text = await FS.readFile(readme, 'utf8');
    const section = text.slice(text.indexOf('### Unchecked rows and raw queries'));
    const { config } = /```js\n(?<config>[\s\S]*?)```/v.exec(section)!.groups!;
    const cwd = await FS.mkdtemp(Path.join(OS.tmpdir(), 'lamassu-lint-fence-'));
    try {
        // The fence goes after a project's own config, which lints its TypeScript files
        await FS.writeFile(Path.join(cwd, 'fence.js'), config!);
        const configFile = Path.join(cwd, 'eslint.config.js');
        await FS.writeFile(
            configFile,
            "import fence from './fence.js';\nexport default [{ files: ['**/*.ts'] }, ...fence];\n"
        );
        const eslint = new ESLint({ cwd, overrideConfigFile: configFile });
        const [result] = await eslint.lintText(code, { filePath: Path.join(cwd, filePath) });
        return result!.messages.map(message => message.ruleId);
    } finally {
        await FS.rm(cwd, { recursive: true });
    }
};

suite('Lint fence', () => {
    const code = "import pg from 'pg';\nexport const pool = new pg.Pool();\n";

    test('Fires on the database client outside the data module', async () => {
        expect(await lintWithFence('src/routes/list.ts', code)).to.deep.equal([
            'no-restricted-imports',
        ]);
    });

    test('Leaves the data module and other imports alone', async () => {
        expect(await lintWithFence('src/data/pool.ts', code)).to.deep.equal([]);
        expect(
            await lintWithFence(
                'src/routes/list.ts',
                "import { createGate } from 'lamassu';\nexport { createGate };\n"
            )
        ).to.deep.equal([]);
    });
});
