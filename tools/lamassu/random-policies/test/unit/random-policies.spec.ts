import type { PolicyDocument, ResourceDocument, Row } from '@leyman/lamassu-random-policies';
import { expect } from '@leyman/expect';
import { PolicyGenerator } from '@leyman/lamassu-random-policies';
import { Random } from '@leyman/seeded-random';
import { suite, test } from 'mocha-chain';

const drawFrom = (seed: number) => {
    const generator = new PolicyGenerator(new Random(seed));
    const policy = generator.policy();
    const world = generator.world(policy);
    return { generator, policy, world, principal: generator.principal(policy) };
};

const drawn = Array.from({ length: 200 }, (_, seed) => drawFrom(seed));

const valuesOf = (columns: readonly string[], row: Row): string =>
    JSON.stringify(columns.map(column => row[column]));

suite('PolicyGenerator', () => {
    test('Draws the same policy, world and principal for a seed', () => {
        const [first, second] = [drawFrom(1), drawFrom(1)];
        expect(second.policy).to.deep.equal(first.policy);
        expect(second.world).to.deep.equal(first.world);
        expect(second.principal).to.deep.equal(first.principal);
    });

    test('Uses everything a policy document may have', () => {
        const documents = drawn.map(({ policy }) => JSON.stringify(policy));
        for (const part of [
            // Conditions
            '"and":[',
            '"code":"rule"',
            '"const":true',
            '"const":false',
            '"eq":[',
            '"ge":[',
            '"gt":[',
            '"in":[',
            '"intersects":[',
            '"isNull":{',
            '"le":[',
            '"lt":[',
            '"ne":[',
            '"not":{',
            '"or":[',
            '"visible":{',
            // What they read
            '"after":"',
            '"column":"',
            '"context":"now"',
            '"context":"subject"',
            '"field":"',
            '"literal":',
            // Types
            '"boolean?"',
            '"integer?"',
            '"set<integer>"',
            '"set<integer>?"',
            '"set<string>"',
            '"set<string>?"',
            '"string?"',
            '"timestamp"',
            '"timestamp?"',
            '"nullable":true',
            '"nullable":false',
            '"relation":"key"',
            '"relation":"keyAndSubject"',
            '"subject":"integer"',
            '"subject":"string"',
            // Composite keys, the reasons of rules, and names that every object inherits
            '"key":["k1","k2"]',
            '"reason":"',
            '"constructor":{',
            '"hasOwnProperty":"',
            '"name":"valueOf"',
            // Writes
            '"enter":{',
            '"keepsVisible":"',
            '"leave":{',
            '"mayLoseVisibility":"',
            '"ops":{}',
            '"transitions":[',
            '"upsert":{"scopedBy":"',
        ]) {
            const count = documents.filter(document => document.includes(part)).length;
            expect(count, part).to.be.greaterThan(5);
        }
    });

    test('Compares two boolean facts of a row, one of them matched on the subject', () => {
        const isMatched = ({ facts }: ResourceDocument): boolean => {
            const flags = facts.filter(({ type }) => type === 'boolean');
            return flags.length > 1 && flags.some(({ relation }) => relation === 'keyAndSubject');
        };
        const count = drawn
            .flatMap(({ policy }) => Object.values(policy.resources))
            .filter(resource => isMatched(resource))
            .filter(({ views }) =>
                /"(?:eq|ne)":\[\{"fact":"\w+"\},\{"fact":"\w+"\}\]/v.test(JSON.stringify(views))
            ).length;
        expect(count).to.be.greaterThan(20);
    });

    test('Gives rows values that are easily confused', () => {
        const worlds = drawn.map(({ world }) => JSON.stringify(world));
        for (const value of [
            '',
            '1',
            'null',
            'a,b',
            '"',
            'a\0b',
            '\u{2028}',
            '\u{1F600}',
            'é',
            'e\u{301}',
        ]) {
            const text = JSON.stringify(value);
            const count = worlds.filter(world => world.includes(text)).length;
            expect(count, text).to.be.greaterThan(5);
        }
    });

    test('Answers every key that rows of the policy can ask a fact for', () => {
        for (const { generator, policy, world } of drawn) {
            for (const [name, resource] of Object.entries(policy.resources)) {
                const { rows, facts } = world.resources[name]!;
                const asking = [...rows, generator.row(resource), generator.newRow(resource)];
                for (const fact of resource.facts) {
                    const answered = facts[fact.name]!.map(({ key }) => valuesOf(fact.key, key));
                    expect(answered).to.include.members(asking.map(row => valuesOf(fact.key, row)));
                }
            }
        }
    });

    test('Draws new rows with a key that no row has', () => {
        for (const { generator, policy, world } of drawn) {
            for (const [name, resource] of Object.entries(policy.resources)) {
                const taken = world.resources[name]!.rows.map(row => valuesOf(resource.key, row));
                const row = generator.newRow(resource);
                expect(taken).to.not.include(valuesOf(resource.key, row));
            }
        }
    });

    test('Draws every kind of principal, with all of the scope or some', () => {
        const kinds = Map.groupBy(drawn, ({ principal }) => principal.kind);
        expect(new Set(kinds.keys())).to.deep.equal(
            new Set(['delegated', 'service', 'unbounded-service', 'user'])
        );
        const scopes = drawn.map(({ principal, policy }) => {
            const { item } = policy.resources as { readonly item: ResourceDocument };
            const ids = item.writes === undefined ? [] : ['item.create', 'item.op0'];
            return 'scope' in principal && ids.some(id => principal.scope.includes(id));
        });
        expect(new Set(scopes)).to.deep.equal(new Set([true, false]));
    });

    test('Draws a world for a policy it did not draw', () => {
        const generator = new PolicyGenerator(new Random(1));
        const flag: ResourceDocument = {
            key: ['isOn'],
            columns: { isOn: 'boolean', at: 'timestamp?' },
            immutable: [],
            facts: [{ name: 'label', key: ['isOn', 'at'], type: 'string' }],
            code: [],
            views: {},
        };
        const policy: PolicyDocument = {
            lamassu: '0.3',
            subject: 'string',
            facts: [],
            resources: { flag },
        };
        const { rows, facts } = generator.world(policy).resources.flag!;
        expect(rows.length).to.be.within(1, 2);
        // Two booleans, each with four times and null
        expect(facts.label).to.have.length(10);
        // There is no third boolean for a new row
        expect(generator.newRow(flag).isOn).to.be.a('boolean');
    });
});
