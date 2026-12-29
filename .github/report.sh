#!/bin/bash
# Run a command and repeat its errors, or its last lines, in one annotation.
title=$1; shift
"$@" 2>&1 | tee "$RUNNER_TEMP/report.log"
status=${PIPESTATUS[0]}
if [ "$status" = 0 ]; then
  echo "::notice title=$title::passed"
else
  text=$(grep -E -A6 '^error|panicked at|FAIL|failures:' "$RUNNER_TEMP/report.log" | head -c 14000)
  [ -n "$text" ] || text=$(tail -c 6000 "$RUNNER_TEMP/report.log")
  text=${text//'%'/%25}; text=${text//$'\r'/}; text=${text//$'\n'/%0A}
  echo "::error title=$title::$text"
fi
exit "$status"
