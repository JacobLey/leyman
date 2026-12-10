#!/usr/bin/env bash

# Builds a StrykerJS sandbox of a package: build-sandbox.sh <node_modules> <swc-compile> [<biome-config>], run in the
# sandbox.
#
# Links the package's <node_modules> into the sandbox first, since the build needs the package's SWC and configs and
# StrykerJS links it only after the build. Then compiles `src/` and `test/` as the `tsc` and `tsc-test` targets do, with
# <swc-compile> (`@leyman/nx-plugin`'s swc-compile.sh), but with no `tsc`: the mutated source doesn't type-check.
#
# Given <biome-config>, the Biome config the package is formatted with in the workspace, writes a biome.json extending
# it, so tests that format content get the workspace's style here too. Biome's VCS integration is off in it: the
# sandbox isn't in the repository, and Biome fails to find the ignore file the workspace config asks for.

set -e

if [ $# -ne 2 ] && [ $# -ne 3 ]; then
    echo "Usage: build-sandbox.sh <node_modules> <swc-compile> [<biome-config>]" >&2
    exit 2
fi

if [ $# -eq 3 ]; then
    printf '{ "extends": ["%s"], "vcs": { "enabled": false } }\n' "$3" > biome.json
fi

ln -s "$1" node_modules
export PATH="$PWD/node_modules/.bin:$PATH"

bash "$2" ./src ./dist node_modules/@leyman/configs/swcrc.jsonc
bash "$2" ./test ./dist-test node_modules/@leyman/configs/swcrc.jsonc
