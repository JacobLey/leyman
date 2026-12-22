#!/usr/bin/env bash

set -e

# `go-test` writes Go's own coverage profile (c8 only sees JavaScript), held to 100% like `coverage-report`.
#
# Generated files (marked as https://pkg.go.dev/cmd/go#hdr-Generate_Go_files_by_processing_source says) are left
# out: their generator's own tests cover the code it writes, as golangci-lint leaves them to it too.
profile="$(mktemp)"
trap 'rm -f "$profile"' EXIT
module="$(go list -m)"
generated="$(grep -rlE --include='*.go' '^// Code generated .* DO NOT EDIT\.$' . | sed "s|^\./|$module/|" || true)"
if [ -n "$generated" ]; then
    # Profile lines are `<module>/<file>:<range> <statements> <count>`, after a `mode:` line
    grep -vF -f <(printf '%s:\n' $generated) cover.out > "$profile"
else
    cp cover.out "$profile"
fi

# Counted here, as `go tool cover -func` rounds to a tenth of a percent: one line of 2,000 not covered is 100.0% to it.
# A block is listed once per test binary that has it, and is covered when any of them ran it.
uncovered="$(awk '
    NR > 1 { blocks++; if ($2 > 0) ran[$1] += $3 }
    END {
        if (blocks == 0) print "cover.out has no code of this module"
        for (block in ran) if (ran[block] == 0) print block
    }' "$profile" | sort -V)"
if [ -n "$uncovered" ]; then
    echo "Go coverage is not 100%. Not covered (<file>:<from>,<to>, each <line>.<column>):"
    echo "$uncovered"
    exit 1
fi
echo "Go coverage is 100%"
