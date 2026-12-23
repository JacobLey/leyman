#!/usr/bin/env bash

# Keeps one open issue for a scheduled workflow while it fails: opens it when a run fails, comments on it for each one
# that fails after, and closes it once one passes. Run by the last job of the workflow, which needs the others.
#
# From the environment, beside what GitHub Actions sets for every step:
# - TITLE: the issue's title, which no other workflow uses, since it is how a later run finds the issue
# - NEEDS: `toJSON(needs)` of the job, with the result of each job the run is judged by
# - GH_TOKEN: a token with `issues: write`

set -euo pipefail

run_url="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

# Every result but `success`: a job stopped by its timeout is `cancelled`
failed=$(jq -r 'to_entries[] | select(.value.result != "success") | "- `\(.key)`: \(.value.result)"' <<< "$NEEDS")
# Only the workflow's own issue, since anyone can open one with the same title
open=$(gh api --method GET --paginate "repos/$GITHUB_REPOSITORY/issues" \
    -f state=open -f creator='github-actions[bot]' \
    --jq '.[] | select(.title == env.TITLE and .pull_request == null) | .number')
read -r issue <<< "$open" || true

if [ -z "$failed" ]; then
    if [ -n "$issue" ]; then
        gh issue close "$issue" --repo "$GITHUB_REPOSITORY" --comment "[This run]($run_url) passed."
    fi
elif [ -n "$issue" ]; then
    gh issue comment "$issue" --repo "$GITHUB_REPOSITORY" --body "[This run]($run_url) failed:

$failed"
else
    gh issue create --repo "$GITHUB_REPOSITORY" --title "$TITLE" --body "[This run]($run_url) failed:

$failed

The log of the failed job says why. While the scheduled runs keep failing, each one comments here. The next one that passes closes this issue."
fi
