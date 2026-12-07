#!/usr/bin/env bash

# Builds a StrykerJS sandbox of a package: build-sandbox.sh <node_modules> <swc-compile>, run in the sandbox.
#
# Links the package's <node_modules> into the sandbox first, since the build needs the package's SWC and configs and
# StrykerJS links it only after the build. Then compiles `src/` and `test/` as the `tsc` and `tsc-test` targets do, with
# <swc-compile> (`@leyman/nx-plugin`'s swc-compile.sh), but with no `tsc`: the mutated source doesn't type-check.

set -e

if [ $# -ne 2 ]; then
    echo "Usage: build-sandbox.sh <node_modules> <swc-compile>" >&2
    exit 2
fi

ln -s "$1" node_modules
export PATH="$PWD/node_modules/.bin:$PATH"

bash "$2" ./src ./dist node_modules/@leyman/configs/swcrc.jsonc
bash "$2" ./test ./dist-test node_modules/@leyman/configs/swcrc.jsonc
