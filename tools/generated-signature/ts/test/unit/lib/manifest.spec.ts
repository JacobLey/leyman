import { expect } from '@leyman/expect';
import {
    contentHash,
    GeneratedSignatureManifestError,
    parseManifest,
    serializeManifest,
    sign,
    verifyManifestEntry,
} from 'generated-signature';
import { suite, test } from 'mocha-chain';

const encoder = new TextEncoder();

suite('contentHash', () => {
    test('Is versioned', () => {
        expect(contentHash('{}\n')).to.match(/^v1:[\da-f]{32}$/v);
    });

    test('Ignores CRLF line breaks', () => {
        expect(contentHash('a\r\nb\r\n')).to.equal(contentHash('a\nb\n'));
    });

    test('Keeps a lone CR', () => {
        expect(contentHash('a\rb')).to.not.equal(contentHash('a\nb'));
    });

    test('Hashes bytes like text', () => {
        expect(contentHash(encoder.encode('a\r\nb'))).to.equal(contentHash('a\nb'));
    });

    test('Detects changes', () => {
        expect(contentHash('{"a":1}')).to.not.equal(contentHash('{"a":2}'));
    });
});

suite('verifyManifestEntry', () => {
    test('Valid hash', () => {
        expect(verifyManifestEntry('{}\n', { hash: contentHash('{}\n') })).to.deep.equal({
            status: 'valid',
        });
    });

    test('Invalid hash', () => {
        expect(verifyManifestEntry('{"a":1}\n', { hash: contentHash('{}\n') })).to.deep.equal({
            status: 'invalid',
        });
    });

    test('Inline signature', () => {
        const signed = sign('a\n', { filePath: 'a.ts' });
        expect(verifyManifestEntry(encoder.encode(signed), { signature: 'inline' })).to.deep.equal({
            status: 'valid',
        });
    });

    test('Inline signature, as text', () => {
        expect(verifyManifestEntry('a\n', { signature: 'inline' })).to.deep.equal({
            status: 'unsigned',
        });
    });
});

suite('parseManifest', () => {
    const files = {
        'a.json': { hash: 'v1:abc' },
        'b.ts': { signature: 'inline', inputs: { generator: 'genever@1.0.0' } },
    } as const;

    test('Parses a manifest', () => {
        expect(parseManifest(JSON.stringify({ version: 1, files }))).to.deep.equal({
            version: 1,
            files,
        });
    });

    test('Round-trips serializeManifest', () => {
        expect(parseManifest(serializeManifest(files)).files).to.deep.equal(files);
    });

    test('Rejects text that is not JSON', () => {
        expect(() => parseManifest('{'))
            .to.throw(GeneratedSignatureManifestError)
            .that.includes({
                name: 'GeneratedSignatureManifestError',
                message: 'Invalid generated-signature manifest: not valid JSON',
            })
            .with.property('cause')
            .that.is.instanceOf(SyntaxError);
    });

    const entries = (fileEntries: unknown): string =>
        JSON.stringify({ version: 1, files: fileEntries });

    for (const [name, text, detail] of [
        ['Not an object', '[]', 'not an object'],
        ['A string', '"a"', 'not an object'],
        ['Null', 'null', 'not an object'],
        ['Unknown version', JSON.stringify({ version: 2, files: {} }), 'unsupported version 2'],
        [
            'Files not an object',
            JSON.stringify({ version: 1, files: [] }),
            'files is not an object',
        ],
        ['Files null', JSON.stringify({ version: 1, files: null }), 'files is not an object'],
        ['Entry not an object', entries({ a: 'x' }), 'invalid entry for a'],
        ['Entry null', entries({ a: null }), 'invalid entry for a'],
        ['Entry array', entries({ a: [] }), 'invalid entry for a'],
        ['Neither hash nor signature', entries({ a: {} }), 'invalid entry for a'],
        [
            'Both hash and signature',
            entries({ a: { hash: 'x', signature: 'inline' } }),
            'invalid entry for a',
        ],
        [
            'Unknown signature',
            entries({ a: { hash: 'x', signature: 'other' } }),
            'invalid entry for a',
        ],
        [
            'Hash not a string',
            entries({ a: { hash: 1, signature: 'inline' } }),
            'invalid entry for a',
        ],
        ['Unknown key', entries({ a: { hash: 'x', extra: 1 } }), 'invalid entry for a'],
        [
            'Inputs not strings',
            entries({ a: { hash: 'x', inputs: { b: 1 } } }),
            'invalid entry for a',
        ],
        ['Inputs null', entries({ a: { hash: 'x', inputs: null } }), 'invalid entry for a'],
        ['Inputs an array', entries({ a: { hash: 'x', inputs: [] } }), 'invalid entry for a'],
        ['Inputs a string', entries({ a: { hash: 'x', inputs: 'b' } }), 'invalid entry for a'],
        ['Inputs a number', entries({ a: { hash: 'x', inputs: 1 } }), 'invalid entry for a'],
    ] as const) {
        test(`Rejects: ${name}`, () => {
            expect(() => parseManifest(text))
                .to.throw(GeneratedSignatureManifestError)
                .with.property('message', `Invalid generated-signature manifest: ${detail}`);
        });
    }
});

suite('serializeManifest', () => {
    test('Sorts paths and inputs', () => {
        const text = serializeManifest({
            'b.json': { hash: 'v1:b', inputs: { z: '1', a: '2' } },
            'a.json': { hash: 'v1:a' },
        });
        expect(text).to.equal(
            `${JSON.stringify(
                {
                    version: 1,
                    files: {
                        'a.json': { hash: 'v1:a' },
                        'b.json': { hash: 'v1:b', inputs: { a: '2', z: '1' } },
                    },
                },
                null,
                2
            )}\n`
        );
    });
});
