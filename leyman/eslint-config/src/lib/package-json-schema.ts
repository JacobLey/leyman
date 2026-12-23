type Dependencies = Record<string, string>;

export interface PackageJson {
    name: string;
    engines?: { node?: string };
    dependencies?: Dependencies;
    devDependencies?: Dependencies;
    optionalDependencies?: Dependencies;
    peerDependencies?: Dependencies;
}

/**
 * The JSON Schema keywords `packageJsonSchema` uses, which `problemsIn` checks.
 */
type Schema =
    | {
          readonly type: 'object';
          readonly properties?: Readonly<Record<string, Schema>>;
          readonly additionalProperties?: Schema;
          readonly required?: readonly string[];
      }
    | { readonly type: 'string' };

// Written out rather than built with juniper, which lints with this package, so depending on it would be circular.
// `e2e/eslint-config-schema` checks that both stay equivalent to what juniper would build.
const dependenciesSchema = {
    type: 'object',
    additionalProperties: { type: 'string' },
} satisfies Schema;

export const packageJsonSchema = {
    type: 'object',
    properties: {
        name: { type: 'string' },
        engines: {
            type: 'object',
            properties: { node: { type: 'string' } },
        },
        dependencies: dependenciesSchema,
        devDependencies: dependenciesSchema,
        optionalDependencies: dependenciesSchema,
        peerDependencies: dependenciesSchema,
    },
    required: ['name'],
} satisfies Schema;

/**
 * What a value has wrong by a schema.
 *
 * @param value - the value to check
 * @param schema - what it must match
 * @param path - where the value is, such as `engines.node`; empty for the whole file
 * @returns each problem, naming where it is
 */
const problemsIn = (value: unknown, schema: Schema, path = ''): string[] => {
    if (schema.type === 'string') {
        return typeof value === 'string' ? [] : [`${path} must be a string`];
    }
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return [`${path || 'it'} must be an object`];
    }
    const at = (key: string): string => (path ? `${path}.${key}` : key);
    const { additionalProperties, properties = {}, required = [] } = schema;
    const entries = Object.entries(value).filter(([, property]) => property !== undefined);
    const present = new Set(entries.map(([key]) => key));
    return [
        ...required.filter(key => !present.has(key)).map(key => `${at(key)} is missing`),
        ...entries.flatMap(([key, property]) => {
            const propertySchema = Object.hasOwn(properties, key)
                ? properties[key]
                : additionalProperties;
            return propertySchema ? problemsIn(property, propertySchema, at(key)) : [];
        }),
    ];
};

type PackageJsonAsserter = (packageJson: unknown) => asserts packageJson is PackageJson;
export const assertIsPackageJson: PackageJsonAsserter = (
    packageJson: unknown
): asserts packageJson is PackageJson => {
    const problems = problemsIn(packageJson, packageJsonSchema);
    if (problems.length > 0) {
        throw new Error(`Not a valid package.json file: ${problems.join(', ')}`);
    }
};
