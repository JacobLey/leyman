# Each tool is fetched in its own stage (built in parallel), and the final image copies them in last. Bumping one
# tool's version rebuilds its stage and the cheap copies after it, not the slow system installs before them.
#
# Declare each ARG in the stage that uses it, right before its first use: a changed ARG reruns every RUN after its
# declaration in that stage. ARGs before the first FROM are for FROM lines, and for pins more than one stage uses, which
# each of those stages declares again (without a value) right before its first use.
# fork-manifest:repo-only
#
# A `fork-manifest:when <condition>` region is only for a fork with that condition (`leyman/main/fork-manifest.json`).
# fork-manifest:end
# fork-manifest:when dagger
#
# The last stage is the devcontainer's image, the default target. The `ci` stage is CI's toolchain, which the Dagger
# module builds (`base` in `dagger/main.go`), so both take every tool version from this file.
# fork-manifest:end

# https://github.com/devcontainers/images/blob/main/src/base-debian/history
ARG BASE_IMAGE=mcr.microsoft.com/devcontainers/base:2.2.1-debian13@sha256:1f851004adcd3dff3776b4a1da86727cf52280b0fdc9d5b0568c9c7d74274286
# debian:trixie-slim, the Debian release the other images are built on, for the stages that only download a tool
# fork-manifest:when dagger
# CI's toolchain starts from it too
# fork-manifest:end
ARG DEBIAN_IMAGE=debian:trixie-slim@sha256:62bd423aeee912639ca8ee681c2b762cb3e25137e0a92b20be455898a9f034ad
ARG NODE_IMAGE=node:26.13.0-trixie-slim@sha256:e4db4c914bf8ad241bd24804fc25d272d89bad97e68cdc8a1414862790a02c39
# fork-manifest:when go
# fork-manifest:when dagger
# The same Go minor as the Dagger engine (`GolangVersion` in its `engine/distconsts/consts.go`), which builds the CI
# module. No check compares them: check it when bumping Dagger
# fork-manifest:end
ARG GO_IMAGE=golang:1.27.3-trixie@sha256:fbb7ae40b62ff8afe31662df570d39b4f5052ac32b90dae8e60d7657a20a74f4
# fork-manifest:end
# fork-manifest:when rust
ARG RUST_IMAGE=rust:1.99.1-trixie@sha256:09027f873d45b8ecd1dc86f1fa13b7a62b875c961f017a0e331267b350430137
# fork-manifest:end
# fork-manifest:when tofu
ARG TOFU_IMAGE=ghcr.io/opentofu/opentofu:1.13.2-minimal@sha256:622dc6bb98b105c18f53cf419ab64a4f3b88bd9f8c16cc978cf89e4202f4613f
# fork-manifest:end
# Outside the lockfile, so `minimumReleaseAge` can't check it: only bump to a release at least 7 days old
ARG PNPM_VERSION=12.29.0
# fork-manifest:when postgres
# The client tools' (`psql`, `pg_dump`) major version, matching the `postgres` sidecar's: `pg_dump` must be at least the
# server's
ARG POSTGRES_MAJOR=18
# fork-manifest:end

FROM ${NODE_IMAGE} AS node

# fork-manifest:when dagger
# pnpm for CI: the npm package, a native binary, which the `ci` stage copies in whole, so it has no npm
FROM node AS pnpm-ci
ARG PNPM_VERSION
RUN npm install --global pnpm@${PNPM_VERSION}
# fork-manifest:end

# fork-manifest:when tofu
FROM ${TOFU_IMAGE} AS tofu
# fork-manifest:end

# What the stages that only download a tool need, and nothing else. gpg-agent too: gpg starts it even to import a
# public key, and the slim image leaves it out
FROM ${DEBIAN_IMAGE} AS fetch
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates curl gpg gpg-agent

# fork-manifest:when go
FROM ${GO_IMAGE} AS go

# For editors only
FROM go AS gopls
# The latest gopls may need a newer Go than the pinned one: let Go fetch it for this build only
RUN GOTOOLCHAIN=auto go install golang.org/x/tools/gopls@latest

# The prebuilt release, checked against a pinned checksum for each architecture: `sha256sum` of the release's
# `linux-<arch>.tar.gz`. Only bump to a release at least 7 days old, built with a Go at least the `go` directive of
# every `go.mod`
FROM fetch AS golangci-lint
ARG GOLANGCI_LINT_VERSION=2.15.0
ARG GOLANGCI_LINT_AMD64_SHA256=9b7fe6a6bf6334b98decf8d86b11415ea7889afdabdd1959fdce23af2a9ebcea
ARG GOLANGCI_LINT_ARM64_SHA256=b4d8f17068b35ee6060cc2f69a16fb48740d706fbba81661c318649c114a6998
RUN arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
        amd64) sha256=${GOLANGCI_LINT_AMD64_SHA256} ;; \
        arm64) sha256=${GOLANGCI_LINT_ARM64_SHA256} ;; \
        *) echo "No pinned golangci-lint for $arch" >&2; exit 1 ;; \
    esac \
    && release="golangci-lint-${GOLANGCI_LINT_VERSION}-linux-$arch" \
    && curl --fail --silent --show-error --location --retry 3 --output /tmp/golangci-lint.tar.gz \
        "https://github.com/golangci/golangci-lint/releases/download/v${GOLANGCI_LINT_VERSION}/$release.tar.gz" \
    && echo "$sha256  /tmp/golangci-lint.tar.gz" | sha256sum --check --quiet \
    && mkdir /opt/golangci-lint \
    && tar --extract --gzip --file /tmp/golangci-lint.tar.gz --directory /opt/golangci-lint --strip-components=1 \
        "$release/golangci-lint" \
    && rm /tmp/golangci-lint.tar.gz
# fork-manifest:end

# fork-manifest:when rust
# With the components and target the builds need. `cargo-llvm-cov` and `wasm-bindgen` are the releases' prebuilt
# binaries, checked against a pinned checksum for each architecture: `sha256sum` of the release's
# `*-unknown-linux-musl.tar.gz`. Only bump to releases at least 7 days old. `wasm-bindgen` must match the
# `wasm-bindgen` crate in `Cargo.lock`
FROM ${RUST_IMAGE} AS rust
RUN rustup component add rustfmt clippy llvm-tools-preview \
    && rustup target add wasm32-unknown-unknown
ARG CARGO_LLVM_COV_VERSION=0.9.1
ARG CARGO_LLVM_COV_AMD64_SHA256=3fca950394a3c49457657c158b1619cec8dfd2647ae5b48746734c0ab969a522
ARG CARGO_LLVM_COV_ARM64_SHA256=49c0085628392a8d727c4464d91ec417c613c5015f5197cd16d5c05aa3fb5ad1
ARG WASM_BINDGEN_VERSION=0.2.129
ARG WASM_BINDGEN_AMD64_SHA256=82d12bb940e2d4e72e0d5605387fc1b8ca179044e012b620f0ce4e7440e8320e
ARG WASM_BINDGEN_ARM64_SHA256=2ed4351c35dd9440308bbb02767d47ea278efe851a52465300f3c94f5b6c2a87
RUN case "$(uname -m)" in \
        x86_64) target=x86_64-unknown-linux-musl llvm_cov_sha256=${CARGO_LLVM_COV_AMD64_SHA256} \
            wasm_bindgen_sha256=${WASM_BINDGEN_AMD64_SHA256} ;; \
        aarch64) target=aarch64-unknown-linux-musl llvm_cov_sha256=${CARGO_LLVM_COV_ARM64_SHA256} \
            wasm_bindgen_sha256=${WASM_BINDGEN_ARM64_SHA256} ;; \
        *) echo "No pinned Rust tools for $(uname -m)" >&2; exit 1 ;; \
    esac \
    && curl --fail --silent --show-error --location --retry 3 --output /tmp/llvm-cov.tar.gz \
        "https://github.com/taiki-e/cargo-llvm-cov/releases/download/v${CARGO_LLVM_COV_VERSION}/cargo-llvm-cov-$target.tar.gz" \
    && echo "$llvm_cov_sha256  /tmp/llvm-cov.tar.gz" | sha256sum --check --quiet \
    && tar --extract --gzip --file /tmp/llvm-cov.tar.gz --directory /usr/local/cargo/bin cargo-llvm-cov \
    && curl --fail --silent --show-error --location --retry 3 --output /tmp/wasm-bindgen.tar.gz \
        "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/${WASM_BINDGEN_VERSION}/wasm-bindgen-${WASM_BINDGEN_VERSION}-$target.tar.gz" \
    && echo "$wasm_bindgen_sha256  /tmp/wasm-bindgen.tar.gz" | sha256sum --check --quiet \
    && tar --extract --gzip --file /tmp/wasm-bindgen.tar.gz --directory /usr/local/cargo/bin --strip-components=1 \
        --wildcards '*/wasm-bindgen' '*/wasm-bindgen-test-runner' '*/wasm2es6js' \
    && rm /tmp/llvm-cov.tar.gz /tmp/wasm-bindgen.tar.gz

# For editors only
FROM rust AS rust-dev
RUN rustup component add rust-analyzer rust-src
# fork-manifest:end

# fork-manifest:when aws-emulator
# AWS Emulator, a local server for AWS APIs (DynamoDB...), for tests to spawn. Only its binary and license are kept: the
# package's only dependency is libc. Only bump to a release at least 7 days old, from
# https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS/versions.json (`1.0.290.1` there is `1.0.290` here).
# The signature is checked against the fingerprint of AWS's publishing key, from
# https://docs.aws.amazon.com/emulator/latest/userguide/getting-started-linux.html
FROM fetch AS aws-emulator
ARG AWS_EMULATOR_VERSION=1.0.290
RUN cd /tmp \
    && package="aws-emulator_${AWS_EMULATOR_VERSION}-1_$(dpkg --print-architecture).deb" \
    && base_url="https://downloads.aws.com/aws-emulator/packages/aws-emulator/LTS" \
    && curl --fail --silent --show-error --location --retry 3 --remote-name "$base_url/$package" \
        --remote-name "$base_url/$package.sig" \
    && export GNUPGHOME="$(mktemp -d)" \
    && curl --fail --silent --show-error --location --retry 3 https://downloads.aws.com/keys/gpg/current.asc \
        | gpg --batch --quiet --import \
    && gpg --batch --status-fd 1 --verify "$package.sig" "$package" 2>/dev/null \
        | grep --quiet '^\[GNUPG:\] VALIDSIG .* 98BCF336A3BE53B734E967C52E5BF49BD940F624$' \
    && dpkg-deb --extract "$package" /tmp/aws-emulator \
    && mv /tmp/aws-emulator/opt/aws-emulator /opt/aws-emulator \
    && rm -rf "$package" "$package.sig" /tmp/aws-emulator "$GNUPGHOME"
# fork-manifest:end

# fork-manifest:when dagger
# CI's toolchain, which the Dagger module builds and adds its pipeline settings to (`base` in `dagger/main.go`): the
# devcontainer's tools, from the same stages, under `/usr/local` and `/opt` rather than a user's home. No npm (pnpm only,
# as in the devcontainer), so nothing silently depends on it. Build it alone with `docker build --target ci .devcontainer`
FROM ${DEBIAN_IMAGE} AS ci
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates
# fork-manifest:when rust
# `cargo test` links with `cc`. Building WASM doesn't need it, with its own bundled linker
RUN apt-get install --yes --no-install-recommends gcc libc6-dev
# fork-manifest:end
# fork-manifest:when postgres
# Client tools (`psql`, `pg_dump`) from the PostgreSQL apt repository. Dagger's `DockerBuild` keeps each `ARG` that a
# `RUN` of the stage (or of a stage it starts from) sees in the container's environment, so CI has `POSTGRES_MAJOR` set
ARG POSTGRES_MAJOR
RUN apt-get install --yes --no-install-recommends postgresql-common \
    && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install --yes --no-install-recommends postgresql-client-${POSTGRES_MAJOR}
# fork-manifest:end
# The tools, last
# fork-manifest:when go
COPY --from=go /usr/local/go /usr/local/go
COPY --from=golangci-lint /opt/golangci-lint/golangci-lint /usr/local/go/bin/golangci-lint
ENV PATH=$PATH:/usr/local/go/bin
# fork-manifest:end
# fork-manifest:when rust
COPY --from=rust /usr/local/rustup /usr/local/rustup
COPY --from=rust /usr/local/cargo /usr/local/cargo
ENV RUSTUP_HOME=/usr/local/rustup
ENV CARGO_HOME=/usr/local/cargo
ENV PATH=$PATH:/usr/local/cargo/bin
# fork-manifest:end
COPY --from=pnpm-ci /usr/local/lib/node_modules/pnpm /usr/local/pnpm
ENV PATH=$PATH:/usr/local/pnpm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
# fork-manifest:when tofu
COPY --from=tofu /usr/local/bin/tofu /usr/local/bin/tofu
# fork-manifest:end
# fork-manifest:when aws-emulator
COPY --from=aws-emulator /opt/aws-emulator /opt/aws-emulator
ENV PATH=$PATH:/opt/aws-emulator/bin
# Never report usage from tests
ENV EMULATOR_TELEMETRY=off
# fork-manifest:end
# fork-manifest:end

FROM ${BASE_IMAGE} AS base
RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install vim -y
ARG USER=leyman
RUN adduser $USER && \
    echo $USER:$USER | chpasswd && \
    adduser $USER sudo
ENV HOME="/home/$USER"

FROM base AS pnpm
ARG PNPM_VERSION
ENV PNPM_HOME="$HOME/.local/share/pnpm"
RUN curl -fsSL https://get.pnpm.io/install.sh | env PNPM_VERSION=$PNPM_VERSION SHELL=bash sh -

# fork-manifest:when playwright
# Lists the system packages Playwright's browsers need, one per line (on `base`, so none are installed yet). The final
# image installs from the list, so that step reruns only when the list changes, not when Node or pnpm do.
FROM base AS playwright-deps
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=pnpm $HOME/.local/share/pnpm $HOME/.local/share/pnpm
# Only for the browsers' system libraries; browsers themselves are installed by the `playwright-install` target
ARG PLAYWRIGHT_VERSION=1.65.2
RUN cd /tmp \
    && $HOME/.local/share/pnpm/bin/pnpm dlx playwright@${PLAYWRIGHT_VERSION} install-deps --dry-run chromium firefox webkit \
        | sed -n 's/^  \([a-z0-9][a-z0-9.+-]*\)$/\1/p' > /playwright-deps.txt \
    && test -s /playwright-deps.txt
# fork-manifest:end

# For ad-hoc scripts only, so not in CI's toolchain. Prebuilt CPython from
# https://github.com/astral-sh/python-build-standalone.
FROM base AS python
# PYTHON_BUILD is the python-build-standalone release tag; only bump to a release at least 7 days old
ARG PYTHON_VERSION=3.14.9
ARG PYTHON_BUILD=20261021
RUN wget "https://github.com/astral-sh/python-build-standalone/releases/download/${PYTHON_BUILD}/cpython-${PYTHON_VERSION}+${PYTHON_BUILD}-$(uname -m)-unknown-linux-gnu-install_only.tar.gz" -O /tmp/python.tar.gz && \
    tar -C $HOME -xzf /tmp/python.tar.gz && \
    mv $HOME/python $HOME/.python && \
    rm /tmp/python.tar.gz

# GitHub CLI, for local use only (not in CI's toolchain). Only bump to a release at least 7 days old
FROM base AS gh
ARG GH_VERSION=2.102.0
RUN wget "https://github.com/cli/cli/releases/download/v${GH_VERSION}/gh_${GH_VERSION}_linux_$(dpkg --print-architecture).tar.gz" -O /tmp/gh.tar.gz \
    && mkdir /opt/gh \
    && tar -C /opt/gh --strip-components=1 -xzf /tmp/gh.tar.gz \
    && rm /tmp/gh.tar.gz

# hyperfine, for local benchmarks such as `scripts/commands/nx-daemon-bench` (not in CI's toolchain). Only the binary is
# kept from the release's package. Only bump to a release at least 7 days old
FROM base AS hyperfine
ARG HYPERFINE_VERSION=2.0.0
RUN wget "https://github.com/sharkdp/hyperfine/releases/download/v${HYPERFINE_VERSION}/hyperfine_${HYPERFINE_VERSION}_$(dpkg --print-architecture).deb" -O /tmp/hyperfine.deb \
    && dpkg-deb --extract /tmp/hyperfine.deb /opt/hyperfine \
    && rm /tmp/hyperfine.deb

# fork-manifest:when dagger
FROM base AS dagger
# `engineVersion` in `dagger/dagger.json`, written by `populate-versions`
ARG DAGGER_VERSION=0.21.12
RUN curl -fsSL https://dl.dagger.io/dagger/install.sh | DAGGER_VERSION=${DAGGER_VERSION} BIN_DIR=/opt/dagger sh
# fork-manifest:end

# The devcontainer's image
FROM base

# fork-manifest:when postgres
# Client tools (`psql`, `pg_dump`) from the PostgreSQL apt repository
ARG POSTGRES_MAJOR
RUN apt-get install --yes --no-install-recommends postgresql-common \
    && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
    && apt-get install --yes --no-install-recommends postgresql-client-${POSTGRES_MAJOR}
# fork-manifest:end

# fork-manifest:when playwright
# System libraries for Playwright's browsers (needs root, so it can't happen at test time), as `install-deps` would
RUN --mount=type=bind,from=playwright-deps,source=/playwright-deps.txt,target=/tmp/playwright-deps.txt \
    xargs --arg-file=/tmp/playwright-deps.txt apt-get install --yes --no-install-recommends
# fork-manifest:end

# Install brew https://brew.sh/
RUN NONINTERACTIVE=1 export LEYMAN_HOMEBREW_CACHE="${HOME}/.cache/Homebrew" LEYMAN_HOMEBREW_PREFIX=/home/linuxbrew/.linuxbrew LEYMAN_BASHRC="${HOME}/.bashrc" \
    && mkdir -p $LEYMAN_HOMEBREW_PREFIX \
    && mkdir -p $LEYMAN_HOMEBREW_CACHE \
    && chown -R $USER:$USER $LEYMAN_HOMEBREW_PREFIX \
    && chown -R $USER:$USER $LEYMAN_HOMEBREW_CACHE \
    && sudo -u $USER /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" \
    && echo >> $LEYMAN_BASHRC \
    && echo "eval \"$($LEYMAN_HOMEBREW_PREFIX/bin/brew shellenv bash)\"" >> $LEYMAN_BASHRC

# Install oh-my-zsh https://ohmyz.sh/
RUN sh -c "$(curl -fsSL https://raw.githubusercontent.com/ohmyzsh/ohmyzsh/master/tools/install.sh)"

# Install Claude
# CLAUDE_CONFIG_DIR is set in docker-compose.yml so config is shared across worktrees
RUN curl -fsSL https://claude.ai/install.sh | bash

# Grant permissions to non-root (before the tools are copied in, already owned by them)
RUN mkdir -p $HOME/.config/vscode-dev-containers && \
    chown -R $USER:$USER $HOME

# The tools, last. No npm: pnpm only
COPY --from=gh /opt/gh/bin/gh /usr/local/bin/gh
COPY --from=hyperfine /opt/hyperfine/usr/bin/hyperfine /usr/local/bin/hyperfine
# fork-manifest:when go
COPY --from=golangci-lint /opt/golangci-lint/golangci-lint /usr/local/bin/golangci-lint
# fork-manifest:end
# fork-manifest:when tofu
COPY --from=tofu /usr/local/bin/tofu /usr/local/bin/tofu
# fork-manifest:end
# fork-manifest:when dagger
COPY --from=dagger --chown=$USER:$USER /opt/dagger/dagger $HOME/.local/bin/dagger
# fork-manifest:end
# fork-manifest:when aws-emulator
COPY --from=aws-emulator /opt/aws-emulator /opt/aws-emulator
ENV PATH=$PATH:/opt/aws-emulator/bin
# Never report usage from tests
ENV EMULATOR_TELEMETRY=off
# fork-manifest:end
COPY --from=python --chown=$USER:$USER $HOME/.python $HOME/.python
ENV PATH=$PATH:$HOME/.python/bin
# fork-manifest:when go
COPY --from=go --chown=$USER:$USER /usr/local/go $HOME/.go
COPY --from=gopls --chown=$USER:$USER /go/bin/gopls $HOME/go/bin/gopls
ENV PATH=$PATH:$HOME/.go/bin
# fork-manifest:end
# fork-manifest:when rust
COPY --from=rust-dev --chown=$USER:$USER /usr/local/rustup $HOME/.rustup
COPY --from=rust-dev --chown=$USER:$USER /usr/local/cargo $HOME/.cargo
ENV PATH=$PATH:$HOME/.cargo/bin
# fork-manifest:end
ENV PNPM_HOME="$HOME/.local/share/pnpm"
COPY --from=pnpm --chown=$USER:$USER $PNPM_HOME $PNPM_HOME
# pnpm 11+ installs global binaries (including itself) under `bin`
ENV PATH="$PNPM_HOME/bin:$PATH"
COPY --from=node /usr/local/bin/node /usr/local/bin/node

# Worktree-specific PATH entries (nx, biome, scripts/commands) are set via `remoteEnv`
# in devcontainer.json, since the workspace path differs per worktree.
