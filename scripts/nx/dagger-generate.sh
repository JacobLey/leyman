#!/usr/bin/env bash

set -e

# Writes the code the module compiles against, which is committed, as the engine doesn't load a module without it. Takes
# a second when nothing changed. In CI, `dagger check --generated=true` fails on stale code from the checkout instead, as
# nothing inside Dagger can reach the engine.
case "${CI:-false}" in
    false | 0 | "") dagger generate --auto-apply ;;
    *) ;;
esac
