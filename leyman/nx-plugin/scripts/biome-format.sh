#!/usr/bin/env bash

set -e

usage='Usage: leyman-biome-format [--write]

Checks the format of the current directory with Biome, or with --write writes the changes.'

write=false
for arg in "$@"; do
    case "$arg" in
        -h | --help)
            echo "$usage"
            exit 0
            ;;
        --write) write=true ;;
        # A typo'd flag must not pass for one that was understood
        *)
            printf 'leyman-biome-format: unexpected argument "%s"\n\n%s\n' "$arg" "$usage" >&2
            exit 2
            ;;
    esac
done

if [ "$write" = true ]; then
    biome format --write .
elif ! biome format .; then
    echo 'To format these files, run the same command with --write' >&2
    exit 1
fi
