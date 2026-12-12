import { expect } from '@leyman/expect';
import { SPEC_VERSION } from 'lamassu';
import { suite, test } from 'mocha-chain';
import { readSpec, vectorFiles, vectors } from '#test/helpers/vectors.js';

suite('Spec version', () => {
    test('Test vectors are of the version in SPEC.md', async () => {
        const spec = await readSpec();
        const version = /^Version (?<version>\d+\.\d+)$/mv.exec(spec)?.groups?.version;
        expect(version).to.equal(vectors.specVersion);
    });

    test('Every test vector file starts with that version', () => {
        for (const file of vectorFiles.values()) {
            expect(Object.entries(file as object)[0]).to.deep.equal([
                'specVersion',
                vectors.specVersion,
            ]);
        }
    });

    test('SPEC_VERSION is the version of the test vectors', () => {
        expect(SPEC_VERSION).to.equal(vectors.specVersion);
    });
});
