#!/usr/bin/env bash

# Fails unless ./dist holds exactly one script and one declaration for each source in ./src, which is what a finished
# build leaves. Another build here at the same time empties ./dist, or is still writing it, and Nx would cache what is
# there as this build's output.

set -e

usage='Usage: leyman-check-dist

Fails unless ./dist holds exactly one script and one declaration for each TypeScript source in ./src.'

for arg in "$@"; do
    case "$arg" in
        -h | --help)
            echo "$usage"
            exit 0
            ;;
    esac
done
if [ $# -gt 0 ]; then
    printf 'leyman-check-dist: unexpected argument "%s"\n\n%s\n' "$1" "$usage" >&2
    exit 2
fi

# The names both sides should have, as `lib/a js`, from the paths on stdin that end as `$1` says
modules() {
    sed -nE "s#^[^/]+/(.*)\.$1\$#\1 \2js#p" | LC_ALL=C sort
}

sources=$(find src -type f ! -name '*.d.ts' ! -name '*.d.mts' ! -name '*.d.cts' | modules '([cm]?)tsx?')
scripts=$(find dist -type f 2> /dev/null | modules '([cm]?)js' || true)
declarations=$(find dist -type f 2> /dev/null | modules 'd\.([cm]?)ts' || true)

# Prints what ./dist lacks and what it has no source for, by file
differences() {
    diff <(echo "$sources") <(echo "$1") | sed -nE \
        -e "s#^< (.+) ([cm]?)js\$#  missing: dist/\1.$2#p" \
        -e "s#^> (.+) ([cm]?)js\$#  without a source: dist/\1.$2#p"
}

found=$(
    differences "$scripts" '\2js'
    differences "$declarations" 'd.\2ts'
)
if [ -n "$found" ]; then
    {
        echo 'dist/ is not a finished build of src/:'
        echo "$found" | head -n 20
        echo
        echo 'Most likely another build ran here at the same time. Once no other is running, rebuild without the cache:'
        echo "  nx run ${NX_TASK_TARGET_PROJECT:-<project>}:build --skip-nx-cache"
    } >&2
    exit 1
fi
