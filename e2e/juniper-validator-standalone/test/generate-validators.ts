/**
 * Generates `generated/validators.js` and its declarations from the Juniper schemas the OpenAPI demo's spec exports,
 * with juniper-validator's `standaloneModule`. Run by the `generate-validators` target, as part of `build`.
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import * as spec from '@leyman/demo-openapi-spec';
import { isSchema } from 'juniper';
import { standaloneModule } from 'juniper-validator';

// Each schema the module exports, by its export name, so `typesFrom` can type each validator by the same name
const schemas = Object.fromEntries(Object.entries(spec).filter(([, value]) => isSchema(value)));

const { js, dts } = standaloneModule({ schemas, typesFrom: '@leyman/demo-openapi-spec' });

const directory = new URL('../generated/', import.meta.url);
await rm(directory, { force: true, recursive: true });
await mkdir(directory);
await Promise.all([
    writeFile(new URL('validators.js', directory), js),
    writeFile(new URL('validators.d.ts', directory), dts),
]);
