import { writeJson } from '@nx/devkit';
import { createTreeWithEmptyWorkspace } from '@nx/devkit/testing';
import { expect } from '@leyman/expect';
import { readWorkspaceVersions, resolveVersion } from '@leyman/nx-plugin';
import { suite, test } from 'mocha-chain';

const missing = (name: string): string =>
    `No version of ${name} in the workspace: add it to the pnpm catalog or to a package first`;

suite('resolveVersion', () => {
    test("Takes the range of nx only for Nx's own plugins, and never the root's own name", async () => {
        const tree = createTreeWithEmptyWorkspace();
        writeJson(tree, 'package.json', { name: 'root', devDependencies: { nx: '^24.0.0' } });
        const versions = await readWorkspaceVersions(tree);

        expect(resolveVersion('@nx/js', versions)).to.equal('^24.0.0');
        expect(() => resolveVersion('chalk', versions)).to.throw(missing('chalk'));
        expect(() => resolveVersion('root', versions)).to.throw(missing('root'));
    });

    test('Fails on an Nx plugin without nx or a catalog', async () => {
        const tree = createTreeWithEmptyWorkspace();
        writeJson(tree, 'package.json', { name: 'root' });
        const versions = await readWorkspaceVersions(tree);

        expect(() => resolveVersion('@nx/js', versions)).to.throw(missing('@nx/js'));
    });
});
