import type { SchemaType } from 'juniper';
import type { bindingsSchema, LifecycleConfig } from 'lifecycle-planner';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { arraySchema, stringSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeStagesSchema, planLifecycle } from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { turboFormat } from '#test/helpers/formats.js';

const dependsOnSchema = arraySchema(stringSchema());
const stagesSchema = makeStagesSchema(dependsOnSchema);

suite('Schemas', () => {
    test('Stages use the dependsOn schema given', () => {
        expect(stagesSchema.toJSON()).to.have.deep.nested.property(
            'additionalProperties.properties.dependsOn',
            dependsOnSchema.toJSON()
        );
    });

    test('Infer types the planner accepts', () => {
        expectTypeOf<{
            stages: SchemaType<typeof stagesSchema>;
            bindings: SchemaType<typeof bindingsSchema>;
        }>().toExtend<LifecycleConfig<string>>();
    });

    test('Plans any stages the schema allows', () => {
        fc.assert(
            fc.property(makeArbitrary(stagesSchema), stages => {
                planLifecycle({ stages, bindings: {} }, turboFormat);
            }),
            { seed: 42 }
        );
    });
});
