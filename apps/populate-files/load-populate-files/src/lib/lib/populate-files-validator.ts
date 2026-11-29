import type { PopulateFileParams } from 'populate-files';
import { booleanSchema, mergeSchema, objectSchema, stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';

const populateFileParam = objectSchema({
    properties: {
        filePath: stringSchema(),
        content: mergeSchema().cast<PopulateFileParams['content']>(),
        signed: booleanSchema(),
        manifestInputs: objectSchema({ additionalProperties: stringSchema() }),
    },
    required: ['filePath', 'content'],
    // The schema can't express "signed requires string content", populate-files checks that.
}).cast<PopulateFileParams>();

// One entry at a time, so a problem is reported at its entry, rather than as both branches of a `oneOf`
export const populateFileParamValidator = makeValidator(populateFileParam);
