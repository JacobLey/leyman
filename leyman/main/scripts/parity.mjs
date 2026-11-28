// The values the devcontainer and CI pin separately, which must match: each with where it is pinned, and how to read
// it there. `check-parity.mjs` compares them, and `docs/scripts/populate-docs.mjs` writes the table of them in the
// devcontainer skill, where each file is a relative link: a fork without the file gets it as a link to this repository.
//
// Each value stays where it is used, and is read with a pattern anchored on its name. A version with one source, such
// as Dagger's, is written into its copies by `populate-versions.mjs` instead.
//
// Has no dependencies, because CI's `test` job runs `check-parity.mjs` straight from the checkout, with no
// `node_modules`.

const dockerfile = '.devcontainer/Dockerfile';
const compose = '.devcontainer/docker-compose.yml';
const daggerModule = 'dagger/main.go';
const workflow = '.github/workflows/ci.yml';
const reportWorkflow = '.github/workflows/comparison-report.yml';
const wrangler = 'infra/nx-cache/worker/wrangler.jsonc';

// `BASE_IMAGE` names the Debian release by number, every other image by codename
const debianCodenames = new Map([['13', 'trixie']]);

/**
 * A pinned value: the `value` group of the pattern's first match, in the file or in what follows the `after` marker.
 *
 * @param file - the file, from the root
 * @param what - what in the file holds it, in Markdown, for the table and for failures
 * @param pattern - a pattern with a `value` group
 * @param after - text the value follows, when the pattern alone isn't specific enough
 * @returns the source: its file, what in it holds the value, and how to read it from the file's text
 */
const pinned = (file, what, pattern, after = '') => ({
    file,
    what,
    read: text => {
        const start = text.indexOf(after);
        return start === -1 ? undefined : pattern.exec(text.slice(start))?.groups?.value;
    },
});

const dockerArg = name =>
    pinned(dockerfile, `\`ARG ${name}\``, new RegExp(`^ARG ${name}=(?<value>.+)$`, 'mv'));
const daggerConst = name =>
    pinned(
        daggerModule,
        `\`${name}\``,
        new RegExp(String.raw`^\s+${name} += "(?<value>.+)"$`, 'mv')
    );
const composeImage = service =>
    pinned(compose, `the \`${service}\` image`, /^ {4}image: (?<value>.+)$/mv, `\n  ${service}:\n`);
const composeEnv = (service, name) =>
    pinned(
        compose,
        `\`${name}\` of \`${service}\``,
        new RegExp(`^ +${name}: (?<value>.+)$`, 'mv'),
        `\n  ${service}:\n`
    );
const workflowEnv = (name, file = workflow) =>
    pinned(file, `\`${name}\``, new RegExp(`^  ${name}: (?<value>.+)$`, 'mv'));
const wranglerVar = name =>
    pinned(wrangler, `\`${name}\``, new RegExp(String.raw`^\s+"${name}": "(?<value>.+)",?$`, 'mv'));

/**
 * The text from a marker (ending in a line feed) to the next line indented no deeper than the marker's line.
 *
 * @param text - the file
 * @param marker - the text the block starts after
 * @returns the block, or `''` without the marker
 */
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
const composeCommand = service => ({
    file: compose,
    what: `the \`${service}\` \`command\``,
    read: text => {
        const args = block(block(text, `\n  ${service}:\n`), '\n    command:\n')
            .split('\n')
            .map(line => /^ {6}- (?<arg>.*)$/v.exec(line)?.groups.arg)
            .filter(arg => arg !== undefined)
            .map(arg => yamlScalar(arg));
        return args.length > 0 ? JSON.stringify(args) : undefined;
    },
});

// A compose service's name, when the compose file has the service
const composeService = service => ({
    file: compose,
    what: `the \`${service}\` service`,
    read: text => (text.includes(`\n  ${service}:\n`) ? service : undefined),
});

// The `Args` a Dagger service function starts its container with, as JSON
const daggerServiceArgs = name => ({
    file: daggerModule,
    what: `the \`Args\` of \`${name}\``,
    read: text => {
        const body = block(text, `\nfunc ${name}() *dagger.Service {\n`);
        const args = /Args: \[\]string\{(?<args>[^\}]*)\}/v.exec(body)?.groups.args;
        return args === undefined
            ? undefined
            : JSON.stringify(
                  args
                      .matchAll(/"(?<arg>[^"]*)"/gv)
                      .map(match => match.groups.arg)
                      .toArray()
              );
    },
});

// The hostname Dagger binds a service function's container under
const daggerBinding = name =>
    pinned(
        daggerModule,
        `the hostname \`${name}\` is bound under`,
        new RegExp(String.raw`WithServiceBinding\("(?<value>[^"]+)", ${name}\(\)\)`, 'v')
    );

/**
 * A source whose value is derived from another's.
 *
 * @param source - the pin it is read from
 * @param what - what is taken from it, given what holds the source's value
 * @param transform - takes the source's value to this one's
 * @returns a source, like `pinned` returns
 */
const derived = (source, what, transform) => ({
    file: source.file,
    what: what(source.what),
    read: text => {
        const value = source.read(text);
        return value === undefined ? undefined : transform(value);
    },
});

// `node:24.22.1-trixie-slim@sha256:...` has the tag `24.22.1-trixie-slim`
const imageTag = image => image.split('@', 1)[0].split(':').at(-1);
const imageVersion = source =>
    derived(
        source,
        what => `the version in ${what}`,
        image => imageTag(image).split('-', 1)[0].replace(/^v/v, '')
    );
const imageVariant = source =>
    derived(
        source,
        what => `the Debian codename in ${what}`,
        image => imageTag(image).split('-', 2)[1]
    );
const majorMinor = source =>
    derived(
        source,
        what => `the minor of ${what}`,
        version => version.split('.', 2).join('.')
    );
const major = source =>
    derived(
        source,
        what => `the major of ${what}`,
        version => version.split('.', 1)[0]
    );

/**
 * Each value that must match, with every place it is pinned, and a note for the table when there is more to know.
 */
export const parityChecks = [
    {
        name: 'Node image',
        sources: [
            dockerArg('NODE_IMAGE'),
            daggerConst('nodeImage'),
            composeImage('nx-cache'),
            composeImage('dagger-nx-cache'),
            pinned('demos/local-ingress/run', '`image`', /^image='(?<value>.+)'$/mv),
        ],
    },
    {
        name: 'Node version',
        sources: [
            imageVersion(daggerConst('nodeImage')),
            workflowEnv('NODE_VERSION'),
            workflowEnv('NODE_VERSION', reportWorkflow),
        ],
        note: 'For the scripts the jobs run on the runner (`actions/setup-node`)',
    },
    { name: 'pnpm', sources: [dockerArg('PNPM_VERSION'), daggerConst('pnpmVersion')] },
    {
        name: 'Go image',
        sources: [dockerArg('GO_IMAGE'), daggerConst('goImage')],
        note: 'At the Go minor of the pinned Dagger engine (`GolangVersion` in its `engine/distconsts/consts.go`), which no check compares: check it when bumping Dagger',
    },
    {
        name: 'golangci-lint',
        sources: [dockerArg('GOLANGCI_LINT_VERSION'), daggerConst('golangciLintVersion')],
        note: "Dagger's has checksums below it. The release must be built with a Go at least the `go` directive of every `go.mod`",
    },
    { name: 'Rust image', sources: [dockerArg('RUST_IMAGE'), daggerConst('rustImage')] },
    {
        name: 'Rust minor',
        sources: [
            majorMinor(imageVersion(daggerConst('rustImage'))),
            pinned('Cargo.toml', '`rust-version`', /^rust-version = "(?<value>.+)"$/mv),
        ],
    },
    {
        name: 'cargo-llvm-cov',
        sources: [dockerArg('CARGO_LLVM_COV_VERSION'), daggerConst('cargoLlvmCovVersion')],
        note: 'Dagger downloads the prebuilt binary, with checksums below it, where the devcontainer compiles it',
    },
    {
        name: 'wasm-bindgen',
        sources: [
            dockerArg('WASM_BINDGEN_VERSION'),
            daggerConst('wasmBindgenVersion'),
            pinned(
                'Cargo.lock',
                'the `wasm-bindgen` crate',
                /^version = "(?<value>.+)"$/mv,
                '\nname = "wasm-bindgen"\n'
            ),
        ],
        note: 'Dagger downloads the prebuilt binary, with checksums below it, where the devcontainer compiles it. A CLI that differs from the crate fails the build',
    },
    {
        name: 'OpenTofu image',
        sources: [dockerArg('TOFU_IMAGE'), daggerConst('tofuImage')],
        note: 'Only its `tofu` binary is copied in',
    },
    {
        name: 'Debian',
        sources: [
            derived(
                dockerArg('BASE_IMAGE'),
                what => `the Debian release in ${what} (\`debian13\` is \`trixie\`)`,
                image =>
                    debianCodenames.get(
                        /debian(?<release>\d+)$/v.exec(imageTag(image))?.groups?.release
                    )
            ),
            derived(
                daggerConst('debianImage'),
                what => `the codename in ${what}`,
                image => imageTag(image).split('-', 1)[0]
            ),
            imageVariant(daggerConst('nodeImage')),
            imageVariant(daggerConst('goImage')),
            imageVariant(daggerConst('rustImage')),
        ],
    },
    {
        name: 'Playwright',
        sources: [
            dockerArg('PLAYWRIGHT_VERSION'),
            daggerConst('playwrightVersion'),
            imageVersion(daggerConst('playwrightImage')),
            pinned(
                'pnpm-workspace.yaml',
                '`playwright` in the catalog',
                /^ {2}playwright: (?<value>.+)$/mv
            ),
        ],
        note: "Dagger doesn't install browsers: tests connect to a `playwright` service (`run-server` in the official image) at `PW_TEST_CONNECT_WS_ENDPOINT`, where the devcontainer launches them locally",
    },
    { name: 'Valkey image', sources: [composeImage('valkey'), daggerConst('valkeyImage')] },
    {
        name: 'Valkey command',
        sources: [composeCommand('valkey'), daggerServiceArgs('valkeyService')],
        note: 'Nothing persisted',
    },
    {
        name: 'Valkey hostname',
        sources: [composeService('valkey'), daggerBinding('valkeyService')],
    },
    { name: 'Postgres image', sources: [composeImage('postgres'), daggerConst('postgresImage')] },
    {
        name: 'Postgres command',
        sources: [composeCommand('postgres'), daggerServiceArgs('postgresService')],
        note: 'Durability off, and more connections for parallel test runs',
    },
    {
        name: 'Postgres hostname',
        sources: [composeService('postgres'), daggerBinding('postgresService')],
    },
    {
        name: 'Postgres password',
        sources: [
            composeEnv('postgres', 'POSTGRES_PASSWORD'),
            pinned(
                daggerModule,
                '`POSTGRES_PASSWORD` of `postgresService`',
                /WithEnvVariable\("POSTGRES_PASSWORD", "(?<value>[^"]+)"\)/v
            ),
        ],
    },
    {
        name: 'DATABASE_URL',
        sources: [composeEnv('leyman', 'DATABASE_URL'), daggerConst('databaseURL')],
    },
    {
        name: 'Postgres major',
        sources: [
            dockerArg('POSTGRES_MAJOR'),
            daggerConst('postgresMajor'),
            major(imageVersion(daggerConst('postgresImage'))),
        ],
        note: "The client tools' (`psql`, `pg_dump`), which must be at least the server's",
    },
    {
        name: 'AWS Emulator',
        sources: [dockerArg('AWS_EMULATOR_VERSION'), daggerConst('awsEmulatorVersion')],
        note: 'Both download the Debian package and check its signature, with `EMULATOR_TELEMETRY=off`',
    },
    {
        name: 'AWS Emulator signing key',
        sources: [
            pinned(
                dockerfile,
                'the fingerprint `gpg` checks',
                /VALIDSIG \.\* (?<value>[\dA-F]{40})\$/v
            ),
            daggerConst('awsEmulatorKeyFingerprint'),
        ],
    },
    {
        name: 'Cache max age',
        sources: [
            workflowEnv('NX_CACHE_MAX_AGE_DAYS'),
            workflowEnv('NX_CACHE_MAX_AGE_DAYS', reportWorkflow),
            wranglerVar('maxAgeDays'),
            pinned(
                'infra/nx-cache/tofu/variables.tf',
                'the default of `max_age_days`',
                /^ {2}default += (?<value>.+)$/mv,
                '\nvariable "max_age_days" {\n'
            ),
        ],
    },
    {
        name: 'Cache refresh age',
        sources: [workflowEnv('NX_CACHE_REFRESH_AFTER_DAYS'), wranglerVar('refreshAfterDays')],
    },
];
