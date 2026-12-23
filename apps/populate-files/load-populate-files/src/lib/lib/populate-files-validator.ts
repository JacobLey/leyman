import type { PopulateFileParams } from 'populate-files';
import { booleanSchema, mergeSchema, objectSchema, stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';

const properties = {
    filePath: stringSchema(),
    content: mergeSchema().cast<PopulateFileParams['content']>(),
    signed: booleanSchema(),
    manifestInputs: objectSchema({ additionalProperties: stringSchema() }),
};

const populateFileParam = objectSchema({
    properties,
    required: ['filePath', 'content'],
    // A misspelled `signed` would write an unsigned file, over whatever was edited in it
    additionalProperties: false,
    // The schema can't express "signed requires string content", populate-files checks that.
}).cast<PopulateFileParams>();

/**
 * Every field an entry may have, to list for one it may not.
 */
export const entryFields: readonly string[] = Object.keys(properties);

// One entry at a time, so a problem is reported at its entry, rather than as both branches of a `oneOf`
export const populateFileParamValidator = makeValidator(populateFileParam);
