import type { x } from 'xenever';
import type { XsdSchemaSet } from 'xenever/xsd';
import { readFile } from 'node:fs/promises';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { parse, XeneverValidationError } from 'xenever';
import { loadXsd } from 'xenever/xsd';
import * as content from '#test/generated/content.js';
import * as names from '#test/generated/names.js';
import * as order from '#test/generated/order.js';
import * as pom from '#test/generated/pom.js';
import * as registry from '#test/generated/registry.js';
import * as shapes from '#test/generated/shapes.js';
import * as tree from '#test/generated/tree.js';
import { codegenFixtures } from './fixtures.js';

/**
 * Loads a fixture's XSD as the generator read it.
 *
 * @param name - `name` of one of the `codegenFixtures`
 * @returns the schema set
 */
const loadFixture = async (name: string): Promise<XsdSchemaSet> => {
    const fixture = codegenFixtures.find(candidate => candidate.name === name)!;
    return loadXsd(fixture.xsd, fixture.options);
};

/**
 * Copies a value of the IR with each wildcard's `declarations` and `anyType` getters, and each element's `types`
 * getter, replaced by the names of what they return, which a deep equality can compare.
 *
 * @param value - a value of the IR
 * @returns the copy
 */
const resolved = (value: unknown): unknown => {
    if (Array.isArray(value)) {
        return value.map(item => resolved(item));
    }
    if (typeof value !== 'object' || value === null) {
        return value;
    }
    return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
            if (key === 'anyType') {
                const { namespace, name } = (item as () => x.ComplexType)();
                return [key, [namespace, name]];
            }
            return [
                key,
                key === 'declarations' || key === 'types'
                    ? (
                          item as () =>
                              | readonly x.Attribute[]
                              | readonly x.ComplexType[]
                              | readonly x.Element[]
                      )().map(named => [named.namespace, named.name])
                    : resolved(item),
            ];
        })
    );
};

/**
 * Asserts a document parses the same with a generated element const as with the loaded declaration.
 *
 * @param fixture - name of the fixture
 * @param generated - the generated const
 * @param document - path of the document
 */
const expectSameParse = async (
    fixture: string,
    generated: x.Element,
    document: string
): Promise<void> => {
    const set = await loadFixture(fixture);
    const loaded = set.elements.find(element => element.name === generated.name)!;
    const xml = await readFile(document, 'utf8');
    expect(parse(xml, generated)).to.deep.equal(parse(xml, loaded));
};

suite('Generated consts', () => {
    test('Parse the order as the loaded schema does', async () => {
        await expectSameParse('order', order.purchaseOrder, 'test/data/codegen/order.xml');
    });

    test('Parse content models as the loaded schema does', async () => {
        await expectSameParse('content', content.content, 'test/data/codegen/content.xml');
    });

    test('Parse names that collide as the loaded schema does', async () => {
        await expectSameParse('names', names.catalog, 'test/data/codegen/names.xml');
    });

    test('Parse the POM as the loaded schema does', async () => {
        await expectSameParse('pom', pom.project, 'test/data/pom/pom.xml');
    });

    test('Parse recursion through a named type as the loaded schema does', async () => {
        await expectSameParse('tree', tree.tree, 'test/data/codegen/tree.xml');
    });

    test('Parse recursion through a global element as the loaded schema does', async () => {
        await expectSameParse('tree', tree.outline, 'test/data/codegen/outline.xml');
    });

    test('Parse identity constraints as the loaded schema does', async () => {
        await expectSameParse('registry', registry.registry, 'test/data/codegen/registry.xml');
    });

    test('Reject a broken identity constraint as the loaded schema does', async () => {
        const [set, xml] = await Promise.all([
            loadFixture('registry'),
            readFile('test/data/codegen/registry.xml', 'utf8'),
        ]);
        const broken = xml.replace('plate="456"', 'plate="457"');
        const reason =
            /^Element `car` has values \("CA", "457"\) that match nothing of `registration`/v;
        expect(() => parse(broken, registry.registry)).to.throw(XeneverValidationError, reason);
        expect(() => parse(broken, set.elements[0]!)).to.throw(XeneverValidationError, reason);
    });

    test('Parse substitution groups and xsi:type as the loaded schema does', async () => {
        await expectSameParse('shapes', shapes.drawing, 'test/data/codegen/shapes.xml');
    });

    test('Parse substitution groups and xsi:type into their printed type', async () => {
        const value: shapes.Drawing = parse(
            await readFile('test/data/codegen/shapes.xml', 'utf8'),
            shapes.drawing
        );
        const { title, circle = [], square, outline, hole = [] } = value.children;
        expect(title).to.equal('Two shapes');
        expect(circle.map(({ type }) => type)).to.deep.equal(['Circle', 'Ring', 'Dot']);
        const rings = circle.filter(shape => shape.type === 'Ring');
        expect(rings.map(ring => ring.children.inner)).to.deep.equal(['1']);
        expect(square).to.deep.equal([{ attributes: { id: 's1', side: '2' } }]);
        expect(outline).to.deep.equal({
            type: 'Group',
            attributes: { id: 'o1' },
            children: {
                member: [
                    { type: 'Square', attributes: { id: 'o2', side: '4' } },
                    {
                        type: 'Group',
                        attributes: { id: 'o3' },
                        children: {
                            member: [{ type: 'Circle', attributes: { id: 'o4', radius: '1' } }],
                        },
                    },
                ],
            },
        });
        expect(hole.map(({ type }) => type)).to.deep.equal(['Circle', 'Ring']);
    });

    test('Reject the abstract head of a substitution group as the loaded schema does', async () => {
        const [set, xml] = await Promise.all([
            loadFixture('shapes'),
            readFile('test/data/codegen/shapes.xml', 'utf8'),
        ]);
        const broken = xml.replace('<square id="s1" side="2"/>', '<shape id="s1"/>');
        const reason = /^Element `shape` is not expected here; expected `circle`/v;
        expect(() => parse(broken, shapes.drawing)).to.throw(XeneverValidationError, reason);
        expect(() => parse(broken, set.elements[0]!)).to.throw(XeneverValidationError, reason);
        expect(() => parse('<shape xmlns="urn:example:shapes" id="a"/>', shapes.shape)).to.throw(
            XeneverValidationError,
            /^Element `shape` is abstract/v
        );
    });

    test('Reject a missing or blocked xsi:type as the loaded schema does', async () => {
        const [set, xml] = await Promise.all([
            loadFixture('shapes'),
            readFile('test/data/codegen/shapes.xml', 'utf8'),
        ]);
        const untyped = xml.replace('<outline xsi:type="s:Group"', '<outline');
        const abstract = /^The type of `outline` is abstract, so it needs an `xsi:type`/v;
        expect(() => parse(untyped, shapes.drawing)).to.throw(XeneverValidationError, abstract);
        expect(() => parse(untyped, set.elements[0]!)).to.throw(XeneverValidationError, abstract);
        const blocked = xml.replace(
            '<hole id="h1" radius="1"/>',
            '<hole id="h1" radius="0" xsi:type="s:Dot"/>'
        );
        const unlisted =
            /^`xsi:type` names `Dot` in `urn:example:shapes`, which is not a type `hole` may have/v;
        expect(() => parse(blocked, shapes.drawing)).to.throw(XeneverValidationError, unlisted);
        expect(() => parse(blocked, set.elements[0]!)).to.throw(XeneverValidationError, unlisted);
    });

    test('Build the same schema values as the loader, without recursion', async () => {
        const [orderSet, contentSet, namesSet, pomSet, registrySet, shapesSet] = await Promise.all(
            ['order', 'content', 'names', 'pom', 'registry', 'shapes'].map(async name =>
                loadFixture(name)
            )
        );
        expect(
            resolved([
                shapes.drawing,
                shapes.label,
                shapes.title,
                shapes.shape,
                shapes.circle,
                shapes.square,
            ])
        ).to.deep.equal(resolved(shapesSet!.elements));
        expect(
            resolved([registry.registry, registry.state, registry.vehicle, registry.person])
        ).to.deep.equal(resolved(registrySet!.elements));
        expect(resolved([content.anything, content.content])).to.deep.equal(
            resolved(contentSet!.elements)
        );
        expect(resolved([order.purchaseOrder, order.comment])).to.deep.equal(
            resolved(orderSet!.elements)
        );
        expect(resolved([names.catalog, names.class_2, names.x_2])).to.deep.equal(
            resolved(namesSet!.elements)
        );
        expect(resolved([pom.project])).to.deep.equal(resolved(pomSet!.elements));
    });
});
