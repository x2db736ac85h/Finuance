#!/usr/bin/env bash
# A check that could not run says so through this script: tools/skip.sh <check> <reason>.
# It prints the line and, inside `make check`, records it (FINUANCE_CHECK_SKIPS), so that the run
# ends with the list of what did not run and fails unless ALLOW_SKIP=1. A check never passes
# silently because its tool is missing.
set -euo pipefail
line="${1:?usage: skip.sh <check> <reason>}: SKIPPED (${2:?usage: skip.sh <check> <reason>})"
echo "$line"
if [ -n "${FINUANCE_CHECK_SKIPS:-}" ]; then echo "$line" >>"$FINUANCE_CHECK_SKIPS"; fi
