#!/usr/bin/env bash

# Checks a project's coverage from its test targets: leyman-coverage-report <c8rc> [c8 options...].

set -e

usage='Usage: leyman-coverage-report <c8rc> [c8 options...]

Checks the coverage the test targets of $NX_TASK_TARGET_PROJECT wrote against the c8 config <c8rc>.
Further options go to `c8 report`.'

for arg in "$@"; do
    case "$arg" in
        -h | --help)
            echo "$usage"
            exit 0
            ;;
    esac
done
case "${1:-}" in
    "" | -*)
        printf 'leyman-coverage-report: the first argument must be the c8 config\n\n%s\n' "$usage" >&2
        exit 2
        ;;
esac

config_file=$1
shift

COVERAGE_DIR="$NX_WORKSPACE_ROOT/.coverage/project/$NX_TASK_TARGET_PROJECT"
COVERAGE_TMP="$COVERAGE_DIR/report-tmp"

# Each test target writes to its own sub-directory (so they can be cached independently),
# but c8 only reads the top level of its temp directory, so flatten into a single directory.
rm -rf "$COVERAGE_TMP"
mkdir -p "$COVERAGE_TMP"
find "$COVERAGE_DIR/tmp" -maxdepth 2 -name "*.json" -exec cp {} "$COVERAGE_TMP/" \;

# The test targets store their coverage with a placeholder for the workspace root, so a result cached at another
# path still applies here: put this workspace's root back for c8. The sibling scripts are found from this file's
# real location, since this may run through a `node_modules/.bin` link.
scripts=$(dirname "$(realpath "${BASH_SOURCE[0]}")")
"$scripts/portable-coverage.mjs" restore "$COVERAGE_TMP"
# c8 doesn't report a callback that shares its line with code that ran, unless it has a name
node "$scripts/name-callbacks.mjs" "$COVERAGE_TMP"

# Files that would count as uncovered though this project has nothing to cover in them
excludes=()
patterns=$(node "$scripts/coverage-excludes.mjs" "$config_file")
while IFS= read -r pattern; do
    [ -z "$pattern" ] || excludes+=("--exclude=$pattern")
done <<< "$patterns"

# lcov paths are from the workspace root: Coverage Gutters matches a file by the end of its path, so
# `src/index.ts`, relative to the package, would show this package's coverage on every package's index.ts.
c8 --temp-directory="$COVERAGE_TMP" -o "$COVERAGE_DIR/report" -c "$config_file" \
    --reporter-options.lcovonly.projectRoot="$NX_WORKSPACE_ROOT" report --all --check-coverage --merge-async "${excludes[@]}" "$@"
