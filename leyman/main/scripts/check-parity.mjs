// Checks that the versions the devcontainer and CI pin separately still match, and the settings of the services both
// run (Postgres and Valkey), so `dagger-test` can't run under a different runtime than local development (see
// "Version parity" in the devcontainer skill).
//
// Each value stays where it is used, and is read with a pattern anchored on its name. A value that can't be found
// fails too, so renaming a pin can't quietly drop it from the check. A version with one source, such as Dagger's, is
// written into its copies by `populate-versions.mjs` instead.
//
// Has no dependencies, because CI's `test` job runs it straight from the checkout, with no `node_modules`.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isInDaggerSource } from './dagger-source.mjs';

const workspaceRoot = path.resolve(import.meta.dirname, '../../..');

const dockerfile = '.devcontainer/Dockerfile';
const compose = '.devcontainer/docker-compose.yml';
const workflow = '.github/workflows/ci.yml';
const reportWorkflow = '.github/workflows/comparison-report.yml';
const wrangler = 'infra/nx-cache/worker/wrangler.jsonc';

// `BASE_IMAGE` names the Debian release by number, every other image by codename
const debianCodenames = new Map([['13', 'trixie']]);

// Reads the `value` group of the pattern's first match, in the file or in what follows the `after` marker
const read = (file, pattern, name, after = '') => {
    const text = readFileSync(path.join(workspaceRoot, file), 'utf8');
    const start = text.indexOf(after);
    return {
        label: `${file} (${name})`,
        value: start === -1 ? undefined : pattern.exec(text.slice(start))?.groups?.value,
    };
};

const dockerArg = name => read(dockerfile, new RegExp(`^ARG ${name}=(?<value>.+)$`, 'mv'), name);
const daggerConst = name =>
    read('dagger/main.go', new RegExp(String.raw`^\s+${name} += "(?<value>.+)"$`, 'mv'), name);
const composeImage = service =>
    read(compose, /^ {4}image: (?<value>.+)$/mv, `${service} image`, `\n  ${service}:\n`);
const workflowEnv = (name, file = workflow) =>
    read(file, new RegExp(`^  ${name}: (?<value>.+)$`, 'mv'), name);
const wranglerVar = name =>
    read(wrangler, new RegExp(String.raw`^\s+"${name}": "(?<value>.+)",?$`, 'mv'), name);

// The text from a marker (ending in a line feed) to the next line indented no deeper than the marker's line, or `''`
// without the marker
const block = (text, marker) => {
    const start = text.indexOf(marker);
    const markerLine = marker.split('\n').find(line => line.trim() !== '');
    const indent = /^ */v.exec(markerLine)[0].length;
    const rest = start === -1 ? '' : text.slice(start + marker.length);
    const end = rest.search(new RegExp(String.raw`^ {0,${indent}}\S`, 'mv'));
    return end === -1 ? rest : rest.slice(0, end);
};

// A YAML scalar as compose reads it, for the plain and quoted forms the compose file uses
const yamlScalar = text =>
    /^'(?<single>.*)'$/v.exec(text)?.groups.single.replaceAll("''", "'") ??
    /^"(?<double>.*)"$/v.exec(text)?.groups.double ??
    text;

// A service's `command` list in the compose file, as JSON so a missing or extra argument shows
const composeCommand = service => {
    const text = readFileSync(path.join(workspaceRoot, compose), 'utf8');
    const command = block(block(text, `\n  ${service}:\n`), '\n    command:\n');
    const args = command
        .split('\n')
        .map(line => /^ {6}- (?<arg>.*)$/v.exec(line)?.groups.arg)
        .filter(arg => arg !== undefined)
        .map(arg => yamlScalar(arg));
    return {
        label: `${compose} (${service} command)`,
        value: args.length > 0 ? JSON.stringify(args) : undefined,
    };
};

// The `Args` a Dagger service function starts its container with, as JSON
const daggerServiceArgs = name => {
    const text = readFileSync(path.join(workspaceRoot, 'dagger/main.go'), 'utf8');
    const body = block(text, `\nfunc ${name}() *dagger.Service {\n`);
    const args = /Args: \[\]string\{(?<args>[^\}]*)\}/v.exec(body)?.groups.args;
    return {
        label: `dagger/main.go (${name} Args)`,
        value:
            args === undefined
                ? undefined
                : JSON.stringify(args.matchAll(/"(?<arg>[^"]*)"/gv).map(match => match.groups.arg).toArray()),
    };
};

// The hostname Dagger binds a service function's container under
const daggerBinding = name =>
    read(
        'dagger/main.go',
        new RegExp(String.raw`WithServiceBinding\("(?<value>[^"]+)", ${name}\(\)\)`, 'v'),
        `${name} binding`
    );
// A compose service's name, when the compose file has it
const composeService = service => ({
    label: `${compose} (services)`,
    value: readFileSync(path.join(workspaceRoot, compose), 'utf8').includes(`\n  ${service}:\n`)
        ? service
        : undefined,
});
const composeEnv = (service, name) =>
    read(compose, new RegExp(`^ +${name}: (?<value>.+)$`, 'mv'), `${service} ${name}`, `\n  ${service}:\n`);

const mapped = ({ label, value }, transform) => ({
    label,
    value: value === undefined ? undefined : transform(value),
});

// `node:24.22.1-trixie-slim@sha256:...` has the tag `24.22.1-trixie-slim`
const imageTag = image => image.split('@', 1)[0].split(':').at(-1);
const imageVersion = source =>
    mapped(source, image => imageTag(image).split('-', 1)[0].replace(/^v/v, ''));
const imageVariant = source => mapped(source, image => imageTag(image).split('-', 2)[1]);

const majorMinor = source => mapped(source, version => version.split('.', 2).join('.'));
const major = source => mapped(source, version => version.split('.', 1)[0]);

const checks = () => ({
    'Node image': [
        dockerArg('NODE_IMAGE'),
        daggerConst('nodeImage'),
        composeImage('nx-cache'),
        composeImage('dagger-nx-cache'),
        read('demos/local-ingress/run', /^image='(?<value>.+)'$/mv, 'image'),
    ],
    'Node version': [
        imageVersion(daggerConst('nodeImage')),
        workflowEnv('NODE_VERSION'),
        workflowEnv('NODE_VERSION', reportWorkflow),
    ],
    pnpm: [dockerArg('PNPM_VERSION'), daggerConst('pnpmVersion')],
    'Go image': [dockerArg('GO_IMAGE'), daggerConst('goImage')],
    'golangci-lint': [dockerArg('GOLANGCI_LINT_VERSION'), daggerConst('golangciLintVersion')],
    'Rust image': [dockerArg('RUST_IMAGE'), daggerConst('rustImage')],
    'Rust minor': [
        majorMinor(imageVersion(daggerConst('rustImage'))),
        read('Cargo.toml', /^rust-version = "(?<value>.+)"$/mv, 'rust-version'),
    ],
    'cargo-llvm-cov': [dockerArg('CARGO_LLVM_COV_VERSION'), daggerConst('cargoLlvmCovVersion')],
    'wasm-bindgen': [
        dockerArg('WASM_BINDGEN_VERSION'),
        daggerConst('wasmBindgenVersion'),
        read(
            'Cargo.lock',
            /^version = "(?<value>.+)"$/mv,
            'wasm-bindgen',
            '\nname = "wasm-bindgen"\n'
        ),
    ],
    'OpenTofu image': [dockerArg('TOFU_IMAGE'), daggerConst('tofuImage')],
    Debian: [
        mapped(dockerArg('BASE_IMAGE'), image =>
            debianCodenames.get(/debian(?<release>\d+)$/v.exec(imageTag(image))?.groups?.release)
        ),
        mapped(daggerConst('debianImage'), image => imageTag(image).split('-', 1)[0]),
        imageVariant(daggerConst('nodeImage')),
        imageVariant(daggerConst('goImage')),
        imageVariant(daggerConst('rustImage')),
    ],
    Playwright: [
        dockerArg('PLAYWRIGHT_VERSION'),
        daggerConst('playwrightVersion'),
        imageVersion(daggerConst('playwrightImage')),
        read('pnpm-workspace.yaml', /^ {2}playwright: (?<value>.+)$/mv, 'playwright'),
    ],
    'Valkey image': [composeImage('valkey'), daggerConst('valkeyImage')],
    'Valkey command': [composeCommand('valkey'), daggerServiceArgs('valkeyService')],
    'Valkey hostname': [composeService('valkey'), daggerBinding('valkeyService')],
    'Postgres image': [composeImage('postgres'), daggerConst('postgresImage')],
    // The settings: durability off and more connections
    'Postgres command': [composeCommand('postgres'), daggerServiceArgs('postgresService')],
    'Postgres hostname': [composeService('postgres'), daggerBinding('postgresService')],
    'Postgres password': [
        composeEnv('postgres', 'POSTGRES_PASSWORD'),
        read(
            'dagger/main.go',
            /WithEnvVariable\("POSTGRES_PASSWORD", "(?<value>[^"]+)"\)/v,
            'POSTGRES_PASSWORD'
        ),
    ],
    DATABASE_URL: [composeEnv('leyman', 'DATABASE_URL'), daggerConst('databaseURL')],
    'AWS Emulator': [dockerArg('AWS_EMULATOR_VERSION'), daggerConst('awsEmulatorVersion')],
    'AWS Emulator signing key': [
        read(dockerfile, /VALIDSIG \.\* (?<value>[\dA-F]{40})\$/v, 'AWS Emulator signing key'),
        daggerConst('awsEmulatorKeyFingerprint'),
    ],
    'Postgres major': [
        dockerArg('POSTGRES_MAJOR'),
        daggerConst('postgresMajor'),
        major(imageVersion(daggerConst('postgresImage'))),
    ],
    'Cache max age': [
        workflowEnv('NX_CACHE_MAX_AGE_DAYS'),
        workflowEnv('NX_CACHE_MAX_AGE_DAYS', reportWorkflow),
        wranglerVar('maxAgeDays'),
        read(
            'infra/nx-cache/tofu/variables.tf',
            /^ {2}default += (?<value>.+)$/mv,
            'max_age_days',
            '\nvariable "max_age_days" {\n'
        ),
    ],
    'Cache refresh age': [
        workflowEnv('NX_CACHE_REFRESH_AFTER_DAYS'),
        wranglerVar('refreshAfterDays'),
    ],
});

const failures = () =>
    Object.entries(checks())
        .filter(([, sources]) => {
            const values = new Set(sources.map(({ value }) => value));
            return values.size > 1 || values.has(undefined);
        })
        .map(([name, sources]) =>
            [
                `${name} differs:`,
                ...sources.map(({ label, value }) => `  ${label}: ${value ?? 'not found'}`),
            ].join('\n')
        );

// The source Dagger tests leaves these directories out (`New` in `dagger/main.go`), so inside it there is nothing to
// compare. The `test` job in CI runs this script from the checkout first, where they do exist.
if (isInDaggerSource(workspaceRoot)) {
    console.log('Skipped: the devcontainer is not part of the source Dagger tests');
} else {
    const found = failures();
    if (found.length > 0) {
        console.error(found.join('\n'));
        process.exitCode = 1;
    }
}
