import type { ManifestEntry, VerifyResult } from 'generated-signature';
import { expect } from '@leyman/expect';
import testVectors from '@leyman/generated-signature-test-vectors/test-vectors.json' with {
    type: 'json',
};
import {
    commentStyle,
    contentHash,
    GeneratedSignatureCommentStyleError,
    GeneratedSignatureMalformedError,
    GeneratedSignatureManifestError,
    GeneratedSignatureSectionIdError,
    manualSection,
    mergeSections,
    parseManifest,
    parseManifestSides,
    parseSections,
    serializeManifest,
    sign,
    verify,
    verifyManifestEntry,
} from 'generated-signature';
import { suite, test } from 'mocha-chain';

interface VectorError {
    readonly kind: string;
    readonly reason?: string;
    readonly line?: number;
}

const errorClasses: Readonly<Record<string, abstract new (...args: never[]) => Error>> = {
    malformed: GeneratedSignatureMalformedError,
    'missing-comment-style': TypeError,
    'unknown-comment-style': GeneratedSignatureCommentStyleError,
    'section-id': GeneratedSignatureSectionIdError,
    manifest: GeneratedSignatureManifestError,
};

const expectError = (fn: () => unknown, error: VectorError): void => {
    const errorClass = errorClasses[error.kind]!;
    expect(fn).to.throw(errorClass);
    if (error.kind === 'malformed') {
        expect(fn).to.throw().that.includes({ reason: error.reason, line: error.line });
    }
};

const flatten = (result: VerifyResult): Record<string, unknown> =>
    result.status === 'malformed'
        ? { status: result.status, reason: result.error.reason, line: result.error.line }
        : result;

const encoder = new TextEncoder();

/**
 * Whether a vector expects an error.
 *
 * @param vector - test vector
 * @returns true if it has an `error`
 */
const isErrorVector = <Vector extends object>(
    vector: Vector
): vector is Extract<Vector, { error: unknown }> => 'error' in vector;

/**
 * Whether a vector expects a result, rather than an error.
 *
 * @param vector - test vector
 * @returns true if it has no `error`
 */
const isResultVector = <Vector extends object>(
    vector: Vector
): vector is Exclude<Vector, { error: unknown }> => !('error' in vector);

/**
 * Sign a vector's text, with its options if it has any.
 *
 * @param vector - `sign` test vector
 * @returns signed text
 */
const signVector = (vector: (typeof testVectors.sign)[number]): string =>
    sign(vector.text, 'options' in vector ? vector.options : undefined);

suite('Test vectors', () => {
    test('commentStyle', () => {
        for (const { filePath, style } of testVectors.commentStyles) {
            expect(commentStyle(filePath), filePath).to.deep.equal(style);
        }
    });

    test('sign', () => {
        const vectors = testVectors.sign.filter(isResultVector);
        for (const vector of vectors) {
            expect(signVector(vector), vector.description).to.equal(vector.signed);
        }
    });

    test('sign errors', () => {
        const vectors = testVectors.sign.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(() => signVector(vector), vector.error);
        }
    });

    test('verify', () => {
        for (const { description, text, ...expected } of testVectors.verify) {
            expect(flatten(verify(text)), description).to.deep.equal(expected);
        }
    });

    test('parseSections', () => {
        const vectors = testVectors.sections.filter(isResultVector);
        for (const vector of vectors) {
            expect(parseSections(vector.text).values().toArray(), vector.description).to.deep.equal(
                vector.sections
            );
        }
    });

    test('parseSections errors', () => {
        const vectors = testVectors.sections.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(() => parseSections(vector.text).values().toArray(), vector.error);
        }
    });

    test('mergeSections', () => {
        const vectors = testVectors.merge.filter(isResultVector);
        for (const vector of vectors) {
            expect(
                mergeSections({ generated: vector.generated, existing: vector.existing }),
                vector.description
            ).to.deep.equal(vector.result);
        }
    });

    test('mergeSections errors', () => {
        const vectors = testVectors.merge.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(
                () => mergeSections({ generated: vector.generated, existing: vector.existing }),
                vector.error
            );
        }
    });

    test('manualSection', () => {
        const vectors = testVectors.manualSection.filter(isResultVector);
        for (const vector of vectors) {
            expect(manualSection(vector.options), vector.description).to.equal(vector.text);
        }
    });

    test('manualSection errors', () => {
        const vectors = testVectors.manualSection.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(() => manualSection(vector.options), vector.error);
        }
    });

    test('contentHash', () => {
        for (const { description, text, hash } of testVectors.contentHash) {
            expect(contentHash(text), description).to.equal(hash);
            expect(contentHash(encoder.encode(text)), description).to.equal(hash);
        }
    });

    test('verifyManifestEntry', () => {
        for (const { description, content, entry, ...expected } of testVectors.manifestEntries) {
            expect(
                flatten(verifyManifestEntry(encoder.encode(content), entry as ManifestEntry)),
                description
            ).to.deep.equal(expected);
        }
    });

    test('parseManifest', () => {
        const vectors = testVectors.parseManifest.filter(isResultVector);
        for (const vector of vectors) {
            expect(parseManifest(vector.text).files, vector.description).to.deep.equal(
                vector.files
            );
        }
    });

    test('parseManifest errors', () => {
        const vectors = testVectors.parseManifest.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(() => parseManifest(vector.text).files, vector.error);
        }
    });

    test('parseManifestSides', () => {
        const vectors = testVectors.parseManifestSides.filter(isResultVector);
        for (const vector of vectors) {
            expect(
                parseManifestSides(vector.text).map(({ files }) => files),
                vector.description
            ).to.deep.equal(vector.sides);
        }
    });

    test('parseManifestSides errors', () => {
        const vectors = testVectors.parseManifestSides.filter(isErrorVector);
        for (const vector of vectors) {
            expectError(() => parseManifestSides(vector.text), vector.error);
        }
    });

    test('serializeManifest', () => {
        for (const { description, files, text } of testVectors.serializeManifest) {
            expect(
                serializeManifest(files as Readonly<Record<string, ManifestEntry>>),
                description
            ).to.equal(text);
        }
    });
});
