#!/usr/bin/env bash
# Keeps one issue per scheduled workflow (Nightly, Weekly): a scheduled run with a failed job opens
# it or adds a comment, and the next run without one closes it. Before this (2026-12-03) a failed
# scheduled run was only a red mark in the Actions tab, and the weekly ZAP scan stayed broken for
# two weeks. Called by the workflows' last job:
#   WORKFLOW=Weekly EVENT=schedule NEEDS='<toJSON(needs)>' RUN=<the run's URL> tools/scheduled-run-issue.sh
# with GH_TOKEN and GH_REPO set for gh. A run started by hand never opens the issue (the person who
# started it is watching), but a clean one closes it.
set -euo pipefail
: "${WORKFLOW:?}" "${EVENT:?}" "${NEEDS:?}" "${RUN:?}"

failed="$(jq -r '[to_entries[] | select(.value.result == "failure" or .value.result == "cancelled") | .key] | join(", ")' <<<"$NEEDS")"
title="$WORKFLOW run failed"
gh label create scheduled-run --color D93F0B --description "A scheduled workflow failed" 2>/dev/null || true
open="$(gh issue list --label scheduled-run --state open --search "in:title \"$title\"" --json number,title \
  --jq "[.[] | select(.title == \"$title\")][0].number // empty")"
day="$(date -u +%F)"

if [ -n "$failed" ]; then
  if [ "$EVENT" != schedule ]; then echo "scheduled-run-issue: failed ($failed), started by hand: no issue"; exit 0; fi
  body="The $WORKFLOW run of $day failed in: $failed. Details: $RUN"
  if [ -n "$open" ]; then
    gh issue comment "$open" --body "$body"
  else
    gh issue create --title "$title" --label scheduled-run --body "$body

A run of this workflow without a failed job closes this issue."
  fi
elif [ -n "$open" ]; then
  gh issue close "$open" --comment "The $WORKFLOW run of $day passed: $RUN"
else
  echo "scheduled-run-issue: nothing failed, no issue open"
fi
